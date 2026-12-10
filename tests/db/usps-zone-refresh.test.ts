import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Refreshing our warehouses' rows of the USPS zone chart from USPS's online lookup (stubbed): other origins are kept,
// changes are counted, a failing warehouse keeps its row, and the monthly schedule runs once.
const enabled = !!process.env.TEST_DATABASE_URL;
process.env.USPS_ZONE_LOOKUP_BASE = "http://usps.test";

describe.skipIf(!enabled)("USPS zone chart refresh (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { refreshZoneChartFromUsps, runScheduledZoneRefresh, loadZoneChart, uspsZone, clearZoneChartCache, parseLookupChart } = await import("@/lib/shipping/usps-zones");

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

  it("runs on its own once a month", async () => {
    calls.length = 0;
    expect(await runScheduledZoneRefresh(new Date("2026-12-20T18:00:00Z"))).toBeNull(); // refreshed 9 days ago
    expect(await runScheduledZoneRefresh(new Date("2027-01-01T18:00:00Z"))).toBeNull(); // before the 2nd
    expect(await runScheduledZoneRefresh(new Date("2027-01-06T18:00:00Z"))).not.toBeNull();
    expect(await runScheduledZoneRefresh(new Date("2027-01-06T19:00:00Z"))).toBeNull();
    expect(calls).toEqual(["891", "431"]);
  });
});
