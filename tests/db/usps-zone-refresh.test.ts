import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Refreshing our warehouses' rows of the USPS zone chart from USPS's online lookup (stubbed): other origins are kept,
// changes are counted, a failing warehouse keeps its row, and the schedule (monthly or weekly, with a daily retry after a total failure) runs it.
const enabled = !!process.env.TEST_DATABASE_URL;
process.env.USPS_ZONE_LOOKUP_BASE = "http://usps.test";

describe.skipIf(!enabled)("USPS zone chart refresh (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { refreshZoneChartFromUsps, runScheduledZoneRefresh, loadZoneChart, zoneChartInfo, uspsZone, clearZoneChartCache, parseLookupChart } = await import("@/lib/shipping/usps-zones");

  const zoneFor: Record<string, string> = { "891": "8", "431": "6" };
  const down = new Set<string>();
  const calls: string[] = [];
  const answer = (prefix: string) => ({
    ZIPCodeError: "",
    ShippingDateError: "",
    PageError: "",
    EffectiveDate: "December 1, 2026",
    Column0: [{ ZipCodes: "005---499", Zone: zoneFor[prefix] }],
    Column1: [{ ZipCodes: "500---999", Zone: "4" }],
  });
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const prefix = url.searchParams.get("zipCode3Digit")!;
      calls.push(prefix);
      if (down.has(prefix)) return new Response("busy", { status: 503, statusText: "Service Unavailable" });
      return Response.json(answer(prefix));
    }) as typeof fetch;
    await prisma.uspsZoneChart.deleteMany({});
    // an uploaded matrix with another origin's row, and an old row for Las Vegas
    await prisma.uspsZoneChart.create({ data: { fileName: "zone.zip", effectiveDate: new Date("2024-04-01"), uploadedBy: "a@b.co", origins: { "891": parseLookupChart({ ...answer("891"), Column0: [{ ZipCodes: "005---499", Zone: "5" }] }).row, "100": "3".repeat(999) } } });
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    await prisma.uspsZoneChart.deleteMany({});
    await prisma.auditLog.deleteMany({ where: { action: "shipping.usps_zone_chart_refreshed" } });
  });

  it("refreshes our warehouses, keeps the other origins and counts changes", async () => {
    const r = await refreshZoneChartFromUsps({ id: null, email: "tester@example.com" }, new Date("2026-12-10T18:00:00Z"));
    expect(r.effectiveDate).toBe("2026-12-01");
    expect(r.warehouses.map((w) => [w.prefix, w.changed, w.added ?? false])).toEqual([
      ["891", 491, false], // 005–499 (less offshore 006–009) went from 5 to 8
      ["431", 0, true],
    ]);
    clearZoneChartCache();
    const chart = (await loadZoneChart())!;
    expect(chart.effectiveDate).toBe("2026-12-01");
    expect(Object.keys(chart.origins).sort()).toEqual(["100", "431", "891"]);
    expect(uspsZone(chart, "89113", "10001")).toBe(8);
    expect(uspsZone(chart, "43125", "60601")).toBe(4);
    expect(uspsZone(chart, "10001", "60601")).toBe(3); // the uploaded row is kept
    const info = (await zoneChartInfo())!;
    expect(info.originPrefixes).toEqual(["100", "431", "891"]);
    const { originPlaces } = await import("@/lib/shipping/zone-chart-text");
    expect(originPlaces(info.originPrefixes, r)).toBe("Las Vegas, NV, Groveport, OH and ZIP prefix 100");
    expect(await prisma.auditLog.count({ where: { action: "shipping.usps_zone_chart_refreshed", success: true } })).toBe(1);
  });

  it("keeps a failing warehouse's row and says why", async () => {
    down.add("431");
    zoneFor["891"] = "7";
    const r = await refreshZoneChartFromUsps({ id: null, email: "tester@example.com" }, new Date("2026-12-11T18:00:00Z"));
    expect(r.warehouses.find((w) => w.prefix === "431")?.error).toContain("503");
    expect(r.warehouses.find((w) => w.prefix === "891")?.changed).toBe(491);
    clearZoneChartCache();
    const chart = (await loadZoneChart())!;
    expect(uspsZone(chart, "43125", "10001")).toBe(6);
    expect(uspsZone(chart, "89113", "10001")).toBe(7);
    down.clear();
  });

  it("runs on its own at the scheduled day and hour (monthly on the 2nd, 3 AM Pacific, by default)", async () => {
    calls.length = 0;
    expect(await runScheduledZoneRefresh(new Date("2027-01-01T11:00:00Z"))).toBeNull(); // the 1st
    const r = await runScheduledZoneRefresh(new Date("2027-01-02T11:00:00Z")); // Sat 2 Jan, 3 AM PST
    expect(r).not.toBeNull();
    expect(typeof r!.durationMs).toBe("number");
    const stored = await prisma.uspsZoneChart.findFirst({ orderBy: { createdAt: "desc" }, select: { refreshResult: true } });
    expect(typeof (stored!.refreshResult as { durationMs?: number }).durationMs).toBe("number");
    expect(await runScheduledZoneRefresh(new Date("2027-01-02T12:00:00Z"))).toBeNull(); // 4 AM
    expect(await runScheduledZoneRefresh(new Date("2027-01-03T11:00:00Z"))).toBeNull(); // the 3rd
    expect(calls).toEqual(["891", "431"]);
  });

  it("follows a weekly schedule, can be turned off, and retries daily after a total failure", async () => {
    const { setSetting, getSetting } = await import("@/lib/settings");
    const before = (await getSetting("shippingRates")).zoneRefresh;
    const weekly = { enabled: true, frequency: "weekly" as const, weekday: 2, monthday: 2, hour: 4, timezone: "America/Los_Angeles" };
    try {
      await setSetting("shippingRates", { zoneRefresh: { ...weekly, enabled: false } });
      expect(await runScheduledZoneRefresh(new Date("2027-01-05T12:00:00Z"))).toBeNull(); // off
      await setSetting("shippingRates", { zoneRefresh: weekly });
      calls.length = 0;
      down.add("891");
      down.add("431");
      const failed = await runScheduledZoneRefresh(new Date("2027-01-05T12:00:00Z")); // Tue 4 AM PST
      expect(failed!.warehouses.every((w) => w.error)).toBe(true);
      expect(await runScheduledZoneRefresh(new Date("2027-01-05T13:00:00Z"))).toBeNull(); // same day: wait
      expect(await runScheduledZoneRefresh(new Date("2027-01-06T11:00:00Z"))).toBeNull(); // next day, wrong hour
      down.clear();
      const retried = await runScheduledZoneRefresh(new Date("2027-01-06T12:00:00Z")); // next day, 4 AM
      expect(retried!.warehouses.some((w) => w.error)).toBe(false);
      expect(await runScheduledZoneRefresh(new Date("2027-01-07T12:00:00Z"))).toBeNull(); // it worked, back to weekly
      expect(calls).toEqual(["891", "431", "891", "431"]);
    } finally {
      down.clear();
      await setSetting("shippingRates", { zoneRefresh: before });
    }
  });
});
