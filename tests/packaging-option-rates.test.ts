import { beforeEach, describe, expect, it, vi } from "vitest";
import { carrierAverages, cheapestOption, compareCost, packageKey, type OptionRates } from "@/lib/packaging/option-rates-view";

const quoteProductWith = vi.fn();
const blendContext = vi.fn();
const blendFor = vi.fn();
vi.mock("@/lib/shipping/product-quote", () => ({ prepareQuoteContext: vi.fn(async () => ({ run: null, zips: {}, chart: new Map() })), quoteProductWith: (...a: unknown[]) => quoteProductWith(...a) }));
vi.mock("@/lib/shipping/blended-view", () => ({ blendContext: (...a: unknown[]) => blendContext(...a), blendFor: (...a: unknown[]) => blendFor(...a), rateOf: (r: { live: number | null }) => ({ amount: r.live }) }));
vi.mock("@/lib/shipping/api-usage", () => ({ flushApiUsage: vi.fn(async () => undefined) }));
vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn(async () => ({ mode: "live", origins: [{ code: "LV", name: "Las Vegas" }, { code: "OH", name: "Ohio" }] })),
}));

const rates = (over: Partial<OptionRates>): OptionRates => ({ mode: "live", origins: [], blended: null, averages: { usps: null, ups: null }, quotes: 42, failed: 0, ...over });
const blended = (cost: number | null) => ({ cost }) as unknown as OptionRates["blended"];

describe("option rates: queue and comparison helpers", () => {
  it("keys a package by its sorted size and weight", () => {
    expect(packageKey({ length: 10, width: 5, height: 10, weight: 5.05 })).toBe(packageKey({ length: 5, width: 10, height: 10, weight: 5.0501 }));
    expect(packageKey({ length: 10, width: 5, height: 10, weight: 5.05 })).not.toBe(packageKey({ length: 10, width: 5, height: 10, weight: 5.15 }));
  });

  it("compares on the blended cost, else the cheaper carrier average", () => {
    expect(compareCost(rates({ blended: blended(9.12), averages: { usps: 5, ups: 6 } }))).toBe(9.12);
    expect(compareCost(rates({ averages: { usps: 8, ups: 6.5 } }))).toBe(6.5);
    expect(compareCost(rates({}))).toBeNull();
    expect(compareCost(null)).toBeNull();
  });

  it("names the cheapest option only once every option is priced", () => {
    const keys = ["a", "b", "c"];
    expect(cheapestOption(keys, { a: rates({ blended: blended(9) }), b: rates({ blended: blended(8) }) })).toBeNull();
    expect(cheapestOption(keys, { a: rates({ blended: blended(9) }), b: rates({ blended: blended(8) }), c: null })).toBe("b");
    expect(cheapestOption(["a"], { a: rates({ blended: blended(9) }) })).toBeNull();
  });

  it("averages each carrier's priced quotes", () => {
    expect(
      carrierAverages([
        { carrier: "USPS", live: 8, error: null },
        { carrier: "USPS", live: 10, error: null },
        { carrier: "UPS", live: 12, error: null },
        { carrier: "UPS", live: null, error: "Over the UPS 150 lb limit" },
      ]),
    ).toEqual({ usps: 9, ups: 12 });
    expect(carrierAverages([])).toEqual({ usps: null, ups: null });
  });
});

describe("optionRates", () => {
  beforeEach(() => {
    quoteProductWith.mockReset();
    blendContext.mockReset();
    blendFor.mockReset();
    quoteProductWith.mockResolvedValue({
      billable: { ups: 6, usps: 5 },
      rows: [
        { carrier: "USPS", live: 9, error: null },
        { carrier: "UPS", live: 11, error: null },
        { carrier: "UPS", live: null, error: "failed" },
      ],
    });
    blendContext.mockResolvedValue({ mix: {} });
    blendFor.mockReturnValue({ cost: 9.5 });
  });

  it("quotes every warehouse at the option's size and weight and blends at the part's own mix", async () => {
    const { optionRates } = await import("@/lib/packaging/option-rates");
    const r = await optionRates({ partNumber: "00062-CASE-10", weight: 5.05, length: 10, width: 10, height: 5 });
    const [, , input, , source] = quoteProductWith.mock.calls[0];
    expect(input).toEqual({ partNumber: "00062-CASE-10", weight: 5.05, dims: { length: 10, width: 10, height: 5 }, origins: ["LV", "OH"] });
    expect(source).toBe("packaging_option");
    expect(blendContext).toHaveBeenCalledWith(["00062-CASE-10"]);
    expect(blendFor.mock.calls[0][1]).toBe("00062-CASE-10");
    expect(blendFor.mock.calls[0][4]).toBeUndefined(); // the part's stored inventory and shipments
    expect(r).toMatchObject({ mode: "live", blended: { cost: 9.5 }, averages: { usps: 9, ups: 11 }, quotes: 3, failed: 1, origins: [{ code: "LV" }, { code: "OH" }] });
  });

  it("uses each warehouse's usual mix without a single part", async () => {
    const { optionRates } = await import("@/lib/packaging/option-rates");
    await optionRates({ partNumber: null, weight: 2, length: 6, width: 4, height: 4 });
    expect(blendContext).toHaveBeenCalledWith([]);
    expect(blendFor.mock.calls[0][1]).toBeNull();
    expect(blendFor.mock.calls[0][4]).toBeNull();
  });
});
