import { afterEach, describe, expect, it, vi } from "vitest";
import {
  asPercent,
  detectCancelled,
  detectCreated,
  detectNotAcknowledged,
  detectPerformanceRisk,
  detectReturns,
  detectShipDue,
  detectCancelRequested,
  diffBuyBox,
  diffItems,
  pickItems,
  pickMetric,
  pickOrders,
  pickPricing,
  pickReturns,
  weeklyScorecard,
} from "@/lib/walmart-comms/detect";
import { decideWalmartAlerts, REMINDER_MS, type AlertState } from "@/lib/walmart-comms/notify";
import { activeSources, dueSources, returnsQuery } from "@/lib/walmart-comms/runner";
import { walmartSettingsSchema } from "@/lib/walmart-comms/schemas";
import { clearWalmartTokenCache, describeWalmartError, walmartDate, walmartPaged } from "@/lib/walmart-comms/client";
import { PERFORMANCE_METRICS, WALMART_EVENT_TYPES } from "@/lib/walmart-comms/types";
import { walmartEventsEmail } from "@/lib/email-templates";
import { normalizeWalmartComms, SETTING_DEFAULTS, type WalmartCommsSettings } from "@/lib/settings";

const now = new Date("2026-12-09T18:00:00Z"); // 10 AM Pacific
const TZ = "America/Los_Angeles";
const hoursAgo = (h: number) => now.getTime() - h * 3_600_000;

// a customer's details as Walmart sends them: none of this may end up in an event
const PII = { name: "Jane Q Customer", phone: "5555550123", email: "jane@example.com", address1: "12 Elm Street" };
const shippingInfo = (shipBy: number) => ({ phone: PII.phone, estimatedShipDate: shipBy, estimatedDeliveryDate: shipBy + 86_400_000, methodCode: "Standard", postalAddress: { name: PII.name, address1: PII.address1, city: "Reno", state: "NV", postalCode: "89501", country: "USA", addressType: "RESIDENTIAL" } });
const line = (n: number, sku: string, status: string, extra: Record<string, unknown> = {}) => ({
  lineNumber: String(n),
  item: { productName: `Product ${sku}`, sku },
  orderLineQuantity: { unitOfMeasurement: "EACH", amount: "1" },
  statusDate: hoursAgo(1),
  orderLineStatuses: { orderLineStatus: [{ status, statusQuantity: { unitOfMeasurement: "EACH", amount: "1" }, ...extra }] },
});
const order = (po: string, placedHoursAgo: number, shipBy: number, lines: unknown[]) => ({ purchaseOrderId: po, customerOrderId: `C${po}`, customerEmailId: PII.email, orderDate: hoursAgo(placedHoursAgo), shippingInfo: shippingInfo(shipBy), orderLines: { orderLine: lines } });
const ordersBody = (orders: unknown[], nextCursor?: string) => ({ list: { meta: { totalCount: orders.length, limit: 200, nextCursor }, elements: { order: orders } } });

describe("orders", () => {
  const body = ordersBody(
    [
      order("1001", 30, hoursAgo(-24), [line(1, "A-1", "Cancelled", { cancellationReason: "CUSTOMER_REQUESTED_SELLER_TO_CANCEL" }), line(2, "A-2", "Shipped")]),
      order("1002", 20, now.getTime(), [line(1, "B-1", "Created")]),
      order("1003", 3, now.getTime() - 86_400_000 * 2, [line(1, "C-1", "Acknowledged")]),
      order("1004", 40, now.getTime(), [line(1, "D-1", "Acknowledged")]),
    ],
    "?limit=200&hasMoreElements=true&soIndex=4",
  );
  const { rows, next } = pickOrders(body);

  it("reads orders and the next cursor, never the customer's details", () => {
    expect(rows.map((o) => o.po)).toEqual(["1001", "1002", "1003", "1004"]);
    expect(next).toBe("?limit=200&hasMoreElements=true&soIndex=4");
    const all = JSON.stringify([rows, detectCancelled(rows, now), detectCreated(rows, TZ), detectNotAcknowledged(rows, now, 12, TZ), detectShipDue(rows, now, TZ)]);
    for (const v of Object.values(PII)) expect(all).not.toContain(v);
  });

  it("reports each cancelled line once, with Walmart's reason", () => {
    const c = detectCancelled(rows, now);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ type: "ORDER_CANCELLED", dedupeKey: "cancel:1001:1", po: "1001", sku: "A-1" });
    expect(c[0].details).toContainEqual({ label: "Reason", value: "CUSTOMER_REQUESTED_SELLER_TO_CANCEL" });
  });

  it("reports orders not acknowledged after the set hours", () => {
    expect(detectNotAcknowledged(rows, now, 12, TZ).map((e) => [e.dedupeKey, e.title])).toEqual([["notack:1002", "PO 1002 not acknowledged after 20 hours"]]);
    expect(detectNotAcknowledged(rows, now, 24, TZ)).toEqual([]);
  });

  it("reports acknowledged orders due today or late, once a day", () => {
    const due = detectShipDue(rows, now, TZ);
    expect(due.map((e) => e.dedupeKey)).toEqual(["shipdue:1003:2026-12-09", "shipdue:1004:2026-12-09"]);
    expect(due[0].title).toBe("PO 1003 is past its ship-by date (Dec 7, 2026)");
    expect(due[1].title).toBe("PO 1004 must ship today");
  });

  it("reports open lines the customer asked to cancel (intentToCancel), once per line", () => {
    const flagged = pickOrders(
      ordersBody([
        order("2001", 5, now.getTime(), [{ ...line(1, "E-1", "Acknowledged"), intentToCancel: "TRUE" }, { ...line(2, "E-2", "Acknowledged"), intentToCancel: "FALSE" }]),
        order("2002", 5, now.getTime(), [{ ...line(1, "F-1", "Created"), intentToCancel: true }]),
        order("2003", 5, now.getTime(), [{ ...line(1, "G-1", "Cancelled"), intentToCancel: "TRUE" }, { ...line(2, "G-2", "Shipped"), intentToCancel: "TRUE" }]),
      ]),
    ).rows;
    expect(flagged[0].lines.map((l) => l.intentToCancel)).toEqual([true, false]);
    const ev = detectCancelRequested(flagged, now, TZ);
    expect(ev.map((e) => e.dedupeKey)).toEqual(["cancelreq:2001:1", "cancelreq:2002:1"]);
    expect(ev[0]).toMatchObject({ type: "ORDER_CANCEL_REQUESTED", po: "2001", sku: "E-1", title: "PO 2001, line 1: customer asked to cancel (E-1)" });
    expect(ev[0].details).toContainEqual({ label: "Status", value: "Acknowledged" });
    const all = JSON.stringify(ev);
    for (const v of Object.values(PII)) expect(all).not.toContain(v);
    expect(detectCancelRequested(rows, now, TZ)).toEqual([]);
  });

  it("reads epoch seconds, epoch ms and ISO dates", () => {
    expect(walmartDate(1765300000)?.toISOString()).toBe(walmartDate(1765300000000)?.toISOString());
    expect(walmartDate("2026-12-09T18:00:00Z")?.toISOString()).toBe("2026-12-09T18:00:00.000Z");
    expect(walmartDate("")).toBeNull();
  });
});

describe("returns", () => {
  const body = {
    meta: { totalCount: 1, nextCursor: "?limit=200&offset=200" },
    returnOrders: [
      {
        returnOrderId: "R1",
        customerEmailId: PII.email,
        customerName: { firstName: "Jane", lastName: "Customer" },
        customerOrderId: "C1001",
        returnOrderDate: "2026-12-08T15:00:00Z",
        returnByDate: "2026-12-23T00:00:00Z",
        returnOrderLines: [{ returnOrderLineNumber: 1, purchaseOrderId: "1001", item: { sku: "A-2", productName: "Product A-2" }, returnReason: "DEFECTIVE", quantity: { measurementValue: 1, unitOfMeasure: "EACH" }, status: "INITIATED", statusTime: "2026-12-08T15:00:00Z" }],
      },
    ],
  };
  it("reports each line per stage, with the reason and no customer details", () => {
    const { rows, next } = pickReturns(body);
    expect(next).toBe("?limit=200&offset=200");
    const ev = detectReturns(rows, "CREATED", now, TZ);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ type: "RETURN_CREATED", dedupeKey: "return:R1:1:CREATED", po: "1001", returnOrderId: "R1", title: "Return R1 started: A-2" });
    expect(ev[0].details).toContainEqual({ label: "Reason", value: "Defective" });
    expect(detectReturns(rows, "COMPLETED", now, TZ)[0].dedupeKey).toBe("return:R1:1:COMPLETED");
    expect(JSON.stringify(ev)).not.toMatch(/Jane|jane@/);
  });
});

describe("items", () => {
  const items = (rows: { sku: string; publishedStatus?: string; reasons?: string[]; availability?: string }[], nextCursor?: string) => ({
    ItemResponse: rows.map((r) => ({ sku: r.sku, productName: `Product ${r.sku}`, publishedStatus: r.publishedStatus ?? "PUBLISHED", ...(r.reasons ? { unpublishedReasons: { reason: r.reasons } } : {}), availability: r.availability ?? "In_stock" })),
    totalItems: rows.length,
    nextCursor,
  });

  it("finds what was unpublished, republished, out of stock and back in stock since the last scan", () => {
    const unpub = pickItems(items([{ sku: "U1", publishedStatus: "UNPUBLISHED", reasons: ["Reasonable price not satisfied"] }], "AoE/abc"));
    expect(unpub.next).toBe("AoE/abc");
    const oos = pickItems(items([{ sku: "O1", availability: "Out_of_stock" }, { sku: "O2", availability: "Out_of_stock" }]));
    const prev = [
      { sku: "U0", productName: "Product U0", unpublished: true, unpublishedReasons: [], outOfStock: false },
      { sku: "O2", productName: "Product O2", unpublished: false, unpublishedReasons: [], outOfStock: true },
      { sku: "O0", productName: "Product O0", unpublished: false, unpublishedReasons: [], outOfStock: true },
    ];
    const { events, next } = diffItems(prev, unpub.rows, oos.rows, "2026-12-09T18:00", now);
    expect(events.map((e) => `${e.type} ${e.sku}`).sort()).toEqual(["ITEM_BACK_IN_STOCK O0", "ITEM_OUT_OF_STOCK O1", "ITEM_REPUBLISHED U0", "ITEM_UNPUBLISHED U1"]);
    expect(events.find((e) => e.sku === "U1")!.details).toContainEqual({ label: "Reasons", value: "Reasonable price not satisfied" });
    expect(next.map((n) => n.sku).sort()).toEqual(["O1", "O2", "U1"]);
    // the same scan again: nothing new
    expect(diffItems(next, unpub.rows, oos.rows, "2026-12-09T19:00", now).events).toEqual([]);
  });
});

describe("Buy Box", () => {
  it("reports a SKU once when its win rate falls below the threshold, in percent either way Walmart gives it", () => {
    expect([asPercent(0.42), asPercent(42), asPercent(null)]).toEqual([42, 42, null]);
    const { rows, totalPages } = pickPricing({ pageContext: { totalPages: 3 }, pricingInsightsResponseList: [{ sku: "S1", buyBoxWinRate: 0.2, currentPrice: 24.99, buyBoxTotalPrice: 21.49, suggestedPrice: 21.99 }, { sku: "S2", buyBoxWinRate: 90 }, { sku: "S3", buyBoxWinRate: 10 }] });
    expect(totalPages).toBe(3);
    const r = diffBuyBox(new Set(["S3"]), rows, 50, "2026-12-09", now);
    expect(r.events.map((e) => e.sku)).toEqual(["S1"]);
    expect(r.events[0].details).toContainEqual({ label: "Buy Box price", value: "$21.49" });
    expect([...r.low.keys()]).toEqual(["S1", "S3"]);
  });
});

describe("seller performance", () => {
  const otd = PERFORMANCE_METRICS.find((m) => m.key === "otd")!;
  const cancel = PERFORMANCE_METRICS.find((m) => m.key === "cancellations")!;
  const metrics = [pickMetric(otd, { payload: { overallRate: 91, sellerAccountableRate: 88.5, performanceRiskLevel: "MONITOR", performanceStandard: "≥ 90%" } }), pickMetric(cancel, { payload: { cumulativeRate: 0.4, performanceRiskLevel: "GOOD" } })];

  it("reports a metric whose risk got worse, not one that stayed or improved", () => {
    expect(metrics[0]).toMatchObject({ rate: 88.5, risk: "MONITOR" });
    const ev = detectPerformanceRisk({ otd: "GOOD", cancellations: "MONITOR" }, metrics, "2026-12-09", now);
    expect(ev.map((e) => e.title)).toEqual(["On-time delivery: Monitor (88.5%)"]);
    expect(detectPerformanceRisk({ otd: "MONITOR" }, metrics, "2026-12-09", now)).toEqual([]);
    expect(detectPerformanceRisk({ otd: "URGENT" }, metrics, "2026-12-09", now)).toEqual([]);
  });

  it("builds the weekly scorecard", () => {
    const w = weeklyScorecard(metrics, "2026-12-07", now);
    expect(w.title).toBe("Weekly performance scorecard: some metrics to watch");
    expect(w.details).toEqual([
      { label: "On-time delivery", value: "88.5% · Monitor" },
      { label: "Cancellations", value: "0.4% · Good" },
    ]);
  });
});

describe("which sources a check reads", () => {
  const s = SETTING_DEFAULTS.walmartComms;
  const checks = (rows: Record<string, { lastCheckedAt: Date | null; lastSuccessAt: Date | null }>) => new Map(Object.entries(rows));

  it("skips sources whose types are all off (Buy Box by default)", () => {
    expect([...activeSources(s)].sort()).toEqual(["items", "orders", "performance", "returns"]);
  });

  it("reads items hourly and performance once a day from its hour; a manual check reads everything on", () => {
    const at = new Date("2026-12-09T15:30:00Z"); // 7:30 AM Pacific
    expect(dueSources(s, checks({ items: { lastCheckedAt: new Date(at.getTime() - 30 * 60_000), lastSuccessAt: null } }), at, "SCHEDULE")).toEqual(["orders", "returns", "performance"]);
    expect(dueSources(s, checks({ items: { lastCheckedAt: new Date(at.getTime() - 60 * 60_000), lastSuccessAt: null }, performance: { lastCheckedAt: at, lastSuccessAt: new Date(at.getTime() - 60_000) } }), at, "SCHEDULE")).toEqual(["orders", "returns", "items"]);
    expect(dueSources(s, checks({}), new Date("2026-12-09T12:00:00Z"), "SCHEDULE")).toEqual(["orders", "returns", "items"]);
    expect(dueSources(s, checks({}), at, "MANUAL")).toEqual(["orders", "returns", "items", "performance"]);
  });
});

describe("failure alerts", () => {
  const ok: AlertState = { source: "orders", name: "Orders", lastError: null, failingSince: null, failureAlertedAt: null };
  it("alerts the first failure, reminds daily, and says when it works again", () => {
    expect(decideWalmartAlerts([ok], [{ source: "orders", error: "401" }], now).failing).toHaveLength(1);
    const alerted = { ...ok, lastError: "401", failingSince: new Date(hoursAgo(2)), failureAlertedAt: new Date(hoursAgo(2)) };
    expect(decideWalmartAlerts([alerted], [{ source: "orders", error: "401" }], now)).toEqual({ failing: [], reminders: [], recovered: [] });
    expect(decideWalmartAlerts([{ ...alerted, failureAlertedAt: new Date(now.getTime() - REMINDER_MS) }], [{ source: "orders", error: "401" }], now).reminders).toHaveLength(1);
    expect(decideWalmartAlerts([alerted], [{ source: "orders", error: "429" }], now).failing).toHaveLength(1);
    expect(decideWalmartAlerts([alerted], [{ source: "orders", error: null }], now).recovered).toHaveLength(1);
  });

  it("explains Walmart errors", () => {
    expect(describeWalmartError("Walmart token request", 401, "Unauthorized", { error: [{ code: "UNAUTHORIZED.GMP_GATEWAY_API", description: "Unauthorized" }] })).toBe(
      "Walmart token request failed (401 Unauthorized): Unauthorized. Check the Client ID and Client Secret (Settings → Walmart API).",
    );
    expect(describeWalmartError("Walmart GET /v3/orders", 400, "", { errors: { error: [{ code: "INVALID_REQUEST", description: "Invalid date" }] } })).toBe("Walmart GET /v3/orders failed (400): Invalid date.");
  });
});

describe("settings", () => {
  const valid = () => ({
    api: {},
    graph: { senderAddress: "", senderName: "" },
    schedule: { enabled: true, intervalMinutes: 15, digestHour: 7, dailyHour: 6, weeklyDay: 1, timezone: TZ },
    defaultTo: ["ecommerce@example.com"],
    types: Object.fromEntries(WALMART_EVENT_TYPES.map((t) => [t.key, { delivery: t.defaultDelivery, to: [] }])),
    thresholds: { notAckHours: 12, buyBoxMinWinRate: 50 },
    alerts: { enabled: false, to: [] },
    retentionDays: 180,
  });

  it("has every type, and fills types added after settings were saved", () => {
    expect(Object.keys(SETTING_DEFAULTS.walmartComms.types)).toHaveLength(WALMART_EVENT_TYPES.length);
    const { ORDER_CREATED: _drop, ...types } = SETTING_DEFAULTS.walmartComms.types;
    void _drop;
    const n = normalizeWalmartComms({ ...SETTING_DEFAULTS.walmartComms, types: { ...types, ORDER_CANCELLED: { delivery: "digest", to: ["a@b.co"] } } as WalmartCommsSettings["types"] });
    expect(n.types.ORDER_CREATED).toEqual({ delivery: "off", to: [] });
    expect(n.types.ORDER_CANCELLED).toEqual({ delivery: "digest", to: ["a@b.co"] });
  });

  it("needs recipients for every type that's on, and refuses a daily weekly scorecard", () => {
    expect(walmartSettingsSchema.safeParse(valid()).success).toBe(true);
    const none = walmartSettingsSchema.safeParse({ ...valid(), defaultTo: [] });
    expect(none.success).toBe(false);
    expect(none.error?.issues[0].path).toEqual([]);
    expect(none.error?.issues[0].message).toContain("Order line cancelled");
    // keys and tests can be set up before any recipients, while automatic checks are off
    const off = valid();
    off.defaultTo = [];
    off.schedule.enabled = false;
    expect(walmartSettingsSchema.safeParse(off).success).toBe(true);
    const own = valid();
    own.defaultTo = [];
    for (const t of WALMART_EVENT_TYPES) own.types[t.key] = { delivery: "off", to: [] };
    own.types.ORDER_CANCELLED = { delivery: "immediate", to: ["CS@Example.com"] as never[] };
    const parsed = walmartSettingsSchema.safeParse(own);
    expect(parsed.success && parsed.data.types.ORDER_CANCELLED.to).toEqual(["cs@example.com"]);
    const weekly = valid();
    weekly.types.PERFORMANCE_WEEKLY = { delivery: "digest", to: [] };
    expect(walmartSettingsSchema.safeParse(weekly).success).toBe(false);
  });
});

describe("the notification email", () => {
  const branding = SETTING_DEFAULTS.branding;
  const ev = (title: string) => ({ title, when: "Dec 9, 2026, 10:00 AM", details: [{ label: "Reason", value: "<script>x</script>" }], url: "http://x/events?event=1" });

  it("names a single event in the subject, counts several, and escapes values", () => {
    expect(walmartEventsEmail(branding, { sections: [{ label: "Order line cancelled", events: [ev("PO 1, line 1 cancelled: A")] }], eventsUrl: "http://x" }).subject).toBe("Walmart: PO 1, line 1 cancelled: A");
    const r = walmartEventsEmail(branding, { sections: [{ label: "Order line cancelled", events: [ev("a"), ev("b")] }, { label: "Return started", events: [ev("c")] }], digest: "Dec 9", eventsUrl: "http://x", test: true });
    expect(r.subject).toBe("[Test] Walmart daily summary, Dec 9: Order line cancelled (2), Return started (1)");
    expect(r.html).toContain("&lt;script&gt;");
    expect(r.html).not.toContain("<script>x");
  });
});

describe("paging", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearWalmartTokenCache();
  });

  it("keeps our filters when Walmart's next cursor leaves them out", async () => {
    const urls: URL[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.pathname === "/v3/token") return Response.json({ access_token: "t", expires_in: 900 });
        urls.push(url);
        const page2 = url.searchParams.get("offset") === "200";
        // Walmart's returns cursor carries only the seller, limit and offset
        return Response.json({ meta: { totalCount: 2, limit: 200, nextCursor: page2 ? "" : "?sellerId=1&limit=200&offset=200" }, returnOrders: [{ returnOrderId: page2 ? "R2" : "R1", returnOrderLines: [] }] });
      }),
    );
    const since = "2026-12-08T18:00:00.000Z";
    const r = await walmartPaged({ clientId: "id", clientSecret: "secret" }, "/v3/returns", { status: "INITIATED", returnLastModifiedStartDate: since, limit: 200 }, pickReturns);
    expect(r.rows.map((x) => x.id)).toEqual(["R1", "R2"]);
    expect(urls).toHaveLength(2);
    expect(Object.fromEntries(urls[1].searchParams)).toEqual({ status: "INITIATED", returnLastModifiedStartDate: since, limit: "200", sellerId: "1", offset: "200" });
  });
});

describe("returns query", () => {
  it("sends the modified-date window with both ends, in Walmart's example format", () => {
    expect(returnsQuery("DELIVERED", new Date("2026-12-08T18:52:10.123Z"), new Date("2026-12-10T17:44:00.456Z"))).toEqual({
      status: "DELIVERED",
      returnLastModifiedStartDate: "2026-12-08T18:22:10Z",
      returnLastModifiedEndDate: "2026-12-10T17:44:00Z",
      limit: 200,
    });
  });
});
