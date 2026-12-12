import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Walmart MP Comms Manager against the database, with Walmart's API and Microsoft Graph stubbed: the first check
// only records where things stand; new events are stored and emailed once; digest types wait for the daily summary;
// a failed email is tried again; a failing API sends one failure alert, and the watermark only moves on success.
const enabled = !!process.env.TEST_DATABASE_URL;
process.env.WALMART_API_BASE = "http://walmart.test";
process.env.WALMART_RETRY_MS = "0";

describe.skipIf(!enabled)("Walmart MP Comms Manager (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { encrypt } = await import("@/lib/crypto");
  const { setSetting, getSetting, SETTING_DEFAULTS } = await import("@/lib/settings");
  const { runWalmartCheck, runScheduledWalmartComms } = await import("@/lib/walmart-comms/runner");
  const { clearWalmartTokenCache } = await import("@/lib/walmart-comms/client");
  const { clearGraphTokenCache } = await import("@/lib/graph-mail");

  // Walmart's data at the moment (each check reads it)
  const api = {
    tokenFails: false,
    changed: [] as unknown[],
    notAcked: [] as unknown[],
    acked: [] as unknown[],
    returnsInitiated: [] as unknown[],
    unpublished: [] as unknown[],
    outOfStock: [] as unknown[],
    risk: "GOOD",
  };
  const calls: string[] = [];
  const mail: { to: string[]; subject: string; html: string }[] = [];
  let mailDown = false;

  const order = (po: string, placed: Date, lines: { line: number; sku: string; status: string; reason?: string }[]) => ({
    purchaseOrderId: po,
    customerOrderId: `C${po}`,
    customerEmailId: "jane@example.com",
    orderDate: placed.getTime(),
    shippingInfo: { phone: "5555550123", estimatedShipDate: placed.getTime() + 2 * 86_400_000, postalAddress: { name: "Jane Q Customer", address1: "12 Elm Street" } },
    orderLines: { orderLine: lines.map((l) => ({ lineNumber: String(l.line), item: { sku: l.sku, productName: `Product ${l.sku}` }, orderLineQuantity: { amount: "1" }, statusDate: placed.getTime(), orderLineStatuses: { orderLineStatus: [{ status: l.status, statusQuantity: { amount: "1" }, cancellationReason: l.reason }] } })) },
  });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  const T0 = new Date("2026-12-09T15:30:00Z"); // Wednesday 7:30 AM Pacific
  const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
  const subjects = () => mail.map((m) => m.subject);

  beforeAll(async () => {
    await prisma.walmartEvent.deleteMany();
    await prisma.walmartItemState.deleteMany();
    await prisma.walmartCheck.deleteMany();
    await setSetting("email", { ...SETTING_DEFAULTS.email, tenantId: "", clientId: "", encClientSecret: null, senderAddress: "" });
    await setSetting("walmartComms", {
      ...SETTING_DEFAULTS.walmartComms,
      api: { encClientId: encrypt("wm-client"), encClientSecret: encrypt("wm-secret") },
      graph: { encTenantId: encrypt("t"), encClientId: encrypt("c"), encClientSecret: encrypt("s"), senderAddress: "walmart@example.com", senderName: "Walmart" },
      schedule: { ...SETTING_DEFAULTS.walmartComms.schedule, enabled: true },
      defaultTo: ["ecommerce@example.com"],
      alerts: { enabled: true, to: ["it@example.com"] },
    });
    clearWalmartTokenCache();
    clearGraphTokenCache();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = new URL(input);
        if (url.host === "walmart.test") {
          calls.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
          const q = url.searchParams;
          if (url.pathname === "/v3/token") return api.tokenFails ? json({ error: [{ code: "UNAUTHORIZED", description: "Invalid client credentials" }] }, 401) : json({ access_token: "wm-token", expires_in: 900 });
          if (url.pathname === "/v3/orders") {
            const list = q.get("status") === "Created" ? api.notAcked : q.get("status") === "Acknowledged" ? api.acked : api.changed;
            return json({ list: { meta: { totalCount: list.length, limit: 200 }, elements: { order: list } } });
          }
          if (url.pathname === "/v3/returns") return json({ meta: { totalCount: 0 }, returnOrders: q.get("status") === "INITIATED" ? api.returnsInitiated : [] });
          if (url.pathname === "/v3/items") return json({ ItemResponse: q.get("publishedStatus") === "UNPUBLISHED" ? api.unpublished : api.outOfStock, totalItems: 0 });
          if (url.pathname === "/v3/insights/performance/otd/summary") return json({ payload: { sellerAccountableRate: api.risk === "GOOD" ? 97 : 88, performanceRiskLevel: api.risk } });
          if (url.pathname.startsWith("/v3/insights/performance/")) return json({ errors: [{ description: "Not found" }] }, 404);
          return json({ errors: [{ description: `unexpected ${url.pathname}` }] }, 500);
        }
        // Microsoft Graph
        if (input.includes("/oauth2/v2.0/token")) return json({ access_token: "g", expires_in: 3600 });
        if (mailDown) return json({ error: { code: "ErrorAccessDenied", message: "Access is denied" } }, 403);
        const m = JSON.parse(String(init?.body)).message;
        mail.push({ to: m.toRecipients.map((r: { emailAddress: { address: string } }) => r.emailAddress.address), subject: m.subject, html: m.body.content });
        return new Response(null, { status: 202 });
      }),
    );
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    delete process.env.WALMART_API_BASE;
    await prisma.walmartEvent.deleteMany();
    await prisma.walmartItemState.deleteMany();
    await prisma.walmartCheck.deleteMany();
    await setSetting("walmartComms", SETTING_DEFAULTS.walmartComms);
    await setSetting("email", SETTING_DEFAULTS.email);
  });

  it("the first check records where things stand and emails nothing", async () => {
    api.changed = [order("900", at(-600), [{ line: 1, sku: "OLD-1", status: "Cancelled", reason: "Old" }])];
    api.unpublished = [{ sku: "U1", productName: "Product U1", publishedStatus: "UNPUBLISHED", unpublishedReasons: { reason: ["Price"] } }];
    const r = await runWalmartCheck("SCHEDULE", undefined, T0);
    expect(r.results.map((x) => [x.source, x.ok, x.baseline])).toEqual([
      ["orders", true, true],
      ["returns", true, true],
      ["items", true, true],
      ["performance", true, true],
    ]);
    // the past (an old cancellation, an item already unpublished) isn't read or emailed
    expect(calls.some((c) => c.includes("lastModifiedStartDate"))).toBe(false);
    expect(await prisma.walmartEvent.count()).toBe(0);
    expect(await prisma.walmartItemState.findMany({ select: { sku: true, unpublished: true } })).toEqual([{ sku: "U1", unpublished: true }]);
    expect(mail).toEqual([]);
  });

  it("emails a new cancellation once, keeps a digest type for the summary and an off type unsent", async () => {
    api.changed = [order("1001", at(10), [{ line: 1, sku: "A-1", status: "Cancelled", reason: "CUSTOMER_REQUESTED_SELLER_TO_CANCEL" }])];
    api.returnsInitiated = [{ returnOrderId: "R1", customerOrderId: "C77", customerEmailId: "jane@example.com", returnOrderDate: at(5).toISOString(), returnOrderLines: [{ returnOrderLineNumber: 1, purchaseOrderId: "77", item: { sku: "B-1" }, returnReason: "DEFECTIVE", quantity: { measurementValue: 1 } }] }];
    await runWalmartCheck("SCHEDULE", undefined, at(15));
    expect(calls.some((c) => c.startsWith("GET /v3/orders?lastModifiedStartDate=2026-12-09T15%3A00%3A00.000Z"))).toBe(true); // last success − 30 min
    expect(subjects()).toEqual(["Walmart: PO 1001, line 1 cancelled: A-1"]);
    expect(mail[0].to).toEqual(["ecommerce@example.com"]);
    expect(mail[0].html).toContain("CUSTOMER_REQUESTED_SELLER_TO_CANCEL");
    const events = await prisma.walmartEvent.findMany({ orderBy: { type: "asc" } });
    expect(events.map((e) => [e.type, e.delivery, !!e.notifiedAt])).toEqual([
      ["ORDER_CANCELLED", "immediate", true],
      ["ORDER_CREATED", "off", false],
      ["RETURN_CREATED", "digest", false],
    ]);
    // nothing of the customer's is stored or sent
    expect(JSON.stringify(events) + mail[0].html).not.toMatch(/Jane|jane@|5555550123|Elm Street/);

    await runWalmartCheck("SCHEDULE", undefined, at(30));
    expect(mail).toHaveLength(1);
    expect(await prisma.walmartEvent.count()).toBe(3);
  });

  it("checks items hourly and reports a newly unpublished item", async () => {
    api.unpublished.push({ sku: "U2", productName: "Product U2", publishedStatus: "UNPUBLISHED", unpublishedReasons: { reason: ["Reasonable price not satisfied"] } });
    await runWalmartCheck("SCHEDULE", undefined, at(45));
    expect(mail).toHaveLength(1); // items aren't due yet
    await runWalmartCheck("SCHEDULE", undefined, at(60));
    expect(subjects().at(-1)).toBe("Walmart: U2 unpublished: Product U2");
  });

  it("sends the daily summary once, the next day at its hour", async () => {
    await runWalmartCheck("SCHEDULE", undefined, at(24 * 60 - 60)); // 6:30 AM: not yet
    expect(subjects().some((s) => s.includes("daily summary"))).toBe(false);
    await runWalmartCheck("SCHEDULE", undefined, at(24 * 60));
    const summary = mail.filter((m) => m.subject.includes("daily summary"));
    expect(summary.map((m) => m.subject)).toEqual(["Walmart daily summary, Dec 10: Return started (1)"]);
    expect(summary[0].html).toContain("Defective");
    await runWalmartCheck("SCHEDULE", undefined, at(24 * 60 + 15));
    expect(mail.filter((m) => m.subject.includes("daily summary"))).toHaveLength(1);
  });

  it("tries an email that couldn't be sent again at the next check", async () => {
    api.changed = [order("1002", at(24 * 60 + 20), [{ line: 2, sku: "A-2", status: "Cancelled" }])];
    mailDown = true;
    const r = await runWalmartCheck("SCHEDULE", undefined, at(24 * 60 + 30));
    expect(r.emailError).toContain("Access is denied");
    const e = await prisma.walmartEvent.findUniqueOrThrow({ where: { dedupeKey: "cancel:1002:2" } });
    expect([e.notifiedAt, e.notifyError?.includes("Access is denied")]).toEqual([null, true]);
    mailDown = false;
    await runWalmartCheck("SCHEDULE", undefined, at(24 * 60 + 45));
    expect(subjects().filter((s) => s.includes("PO 1002"))).toHaveLength(1);
    // the failure alert couldn't go out either (same mail server): it's audit-logged and nothing is recorded
    expect(subjects().filter((s) => s.startsWith("Walmart MP Comms Manager:"))).toEqual([]);
    expect(await prisma.auditLog.findFirst({ where: { action: "walmart_comms.alert_failed" }, orderBy: { createdAt: "desc" } })).toMatchObject({ success: false });
    expect(e.title).toBe("PO 1002, line 2 cancelled: A-2");
  });

  it("alerts once when Walmart refuses the keys, keeps the watermark, then says when it works again", async () => {
    const alerts = () => subjects().filter((s) => s.startsWith("Walmart MP Comms Manager:"));
    const before = alerts().length;
    const wm = (await prisma.walmartCheck.findUniqueOrThrow({ where: { source: "orders" } })).lastSuccessAt;
    api.tokenFails = true;
    clearWalmartTokenCache();
    const r = await runWalmartCheck("SCHEDULE", undefined, at(25 * 60));
    expect(r.results.every((x) => !x.ok && x.error!.includes("Invalid client credentials"))).toBe(true);
    await runWalmartCheck("SCHEDULE", undefined, at(25 * 60 + 15));
    expect(alerts().slice(before)).toEqual(["Walmart MP Comms Manager: failing: Orders, Returns, Items"]);
    expect(mail.at(-1)!.to).toEqual(["it@example.com"]);
    expect((await prisma.walmartCheck.findUniqueOrThrow({ where: { source: "orders" } })).lastSuccessAt).toEqual(wm);
    api.tokenFails = false;
    await runWalmartCheck("SCHEDULE", undefined, at(25 * 60 + 30));
    expect(alerts().at(-1)).toBe("Walmart MP Comms Manager: working again: Orders, Returns");
    // items are checked hourly, so they're tried (and recover) an hour after they failed
    await runWalmartCheck("SCHEDULE", undefined, at(26 * 60));
    expect(alerts().at(-1)).toBe("Walmart MP Comms Manager: working again: Items");
  });

  it("reports performance at risk at the daily check, and only runs on schedule when it's on and due", async () => {
    api.risk = "MONITOR";
    await runWalmartCheck("SCHEDULE", undefined, at(48 * 60)); // the next day, 7:30 AM
    expect(subjects()).toContain("Walmart: On-time delivery: Monitor (88%)");

    const n = calls.length;
    expect(await runScheduledWalmartComms(at(48 * 60 + 5))).toBeNull(); // within the 15-minute interval
    await setSetting("walmartComms", { ...(await getSetting("walmartComms")), schedule: { ...(await getSetting("walmartComms")).schedule, enabled: false } });
    expect(await runScheduledWalmartComms(at(48 * 60 + 60))).toBeNull();
    expect(calls.length).toBe(n);
  });
});
