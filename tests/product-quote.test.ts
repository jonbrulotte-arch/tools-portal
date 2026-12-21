import { describe, expect, it, vi } from "vitest";

// UPS bills 41561 (24.65 lb, 18.2 × 18.1 × 26.1 in) at 39 lb on our account, where the standard ÷139 rule says 61 lb
vi.mock("@/lib/shipping/carriers", () => ({
  getQuoteWithRetry: vi.fn(async (_s: unknown, _m: unknown, q: { carrier: string; zone: number }) =>
    q.carrier === "UPS" ? { amount: 12 + q.zone, billedWeight: 39 } : { amount: 80 },
  ),
}));

const { quoteProductWith, billedBy } = await import("@/lib/shipping/product-quote");
const { billable } = await import("@/lib/shipping/dims");
const { SETTING_DEFAULTS } = await import("@/lib/settings");

describe("product quote vs rate chart", () => {
  const dims = { length: 18.2, width: 18.1, height: 26.1 };
  const s = { ...SETTING_DEFAULTS.shippingRates, mode: "live" as const, origins: [{ code: "GV", name: "Groveport, OH", zip: "43125" }] } as typeof SETTING_DEFAULTS.shippingRates;
  const zips = { GV: Object.fromEntries([2, 3, 4, 5, 6, 7, 8].map((z) => [String(z), "43201"])) };
  const chart = new Map<string, number>([
    ["GROUND_COM|GV|2|39", 20],
    ["GROUND_COM|GV|2|61", 56.35],
  ]);

  it("reads the UPS chart price at the weight UPS billed, not the standard size rule", async () => {
    expect(billable(24.65, dims).ups).toBe(61);
    const { rows, billable: b } = await quoteProductWith({ run: null, zips, chart }, s, { partNumber: "41561", weight: 24.65, dims, origins: ["GV"] });
    const com2 = rows.find((r) => r.service === "GROUND_COM" && r.zone === 2)!;
    expect(com2).toMatchObject({ live: 14, billedWeight: 39, chartWeight: 39, chart: 20, diffPct: -30 });
    expect(b).toMatchObject({ ups: 39, upsTier: 39, upsFrom: "ups", upsBySize: 61 });
    // USPS keeps its own billable weight
    expect(rows.find((r) => r.carrier === "USPS")!.billedWeight).toBeUndefined();
  });

  it("falls back to the standard size rule when UPS doesn't say", () => {
    const bySize = billable(24.65, dims);
    expect(billedBy(bySize, [{}, { billedWeight: null }])).toMatchObject({ ups: 61, upsFrom: "size" });
    expect(billedBy(bySize, [{ billedWeight: 39 }, { billedWeight: 39 }, { billedWeight: 40 }])).toMatchObject({ ups: 39, upsFrom: "ups" });
  });
});
