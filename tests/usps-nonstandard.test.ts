import { describe, expect, it } from "vitest";
import { quoteDiffPct, storedDims, USPS_NONSTANDARD_DEFAULTS, uspsFeeReason, uspsNonstandardFee } from "@/lib/shipping/dims";
import { packageUspsFees, priceChoices, type ChoicePackage } from "@/lib/shipping/carrier-choice";
import { shippingSettingsSchema } from "@/lib/shipping/settings-schema";
import { SETTING_DEFAULTS } from "@/lib/settings";

const on = USPS_NONSTANDARD_DEFAULTS;
const fee = (length: number, width: number, height: number, cfg: typeof on = on) => uspsNonstandardFee({ length, width, height }, cfg);

describe("USPS nonstandard fees", () => {
  it("charges one length fee by the longest side", () => {
    expect(fee(22, 10, 6).total).toBe(0);
    expect(fee(22.1, 10, 6)).toMatchObject({ total: 4.5, parts: [{ kind: "length22", amount: 4.5 }], longest: 22.1 });
    expect(fee(6, 30, 10).total).toBe(4.5);
    expect(fee(10, 6, 30.5)).toMatchObject({ total: 10, parts: [{ kind: "length30", amount: 10 }] });
  });

  it("adds a volume fee over 2 cubic feet, as well as a length fee", () => {
    expect(fee(18, 16, 12).total).toBe(0); // exactly 3,456 in³
    expect(fee(18, 16, 12.1)).toMatchObject({ total: 21, parts: [{ kind: "volume", amount: 21 }] });
    expect(fee(31, 20, 10).total).toBe(31);
    expect(fee(24, 20, 10).total).toBe(25.5);
  });

  it("charges nothing when off, with no box, or with a zero amount", () => {
    expect(fee(31, 20, 10, { ...on, enabled: false })).toMatchObject({ total: 0, parts: [], longest: 31 });
    expect(uspsNonstandardFee(null, on)).toMatchObject({ total: 0, longest: null });
    expect(uspsNonstandardFee({ length: 0, width: 10, height: 10 }, on).total).toBe(0);
    expect(fee(31, 20, 10, { ...on, volume: 0 })).toMatchObject({ total: 10, parts: [{ kind: "length30", amount: 10 }] });
  });

  it("reads a stored item's box", () => {
    expect(storedDims({ length: "24.5", width: 10, height: { toString: () => "6" } })).toEqual({ length: 24.5, width: 10, height: 6 });
    expect(storedDims({ length: 24, width: null, height: 6 })).toBeNull();
  });
});

describe("USPS nonstandard settings", () => {
  it("defaults to on with USPS's fees", () => {
    expect(SETTING_DEFAULTS.shippingRates.blend.uspsNonstandard).toEqual({ enabled: true, length22: 4.5, length30: 10, volume: 21 });
  });

  it("accepts edited amounts, rounds to cents and refuses negatives", () => {
    const base = SETTING_DEFAULTS.shippingRates;
    const ok = shippingSettingsSchema.safeParse({ ...base, blend: { ...base.blend, uspsNonstandard: { enabled: false, length22: "5.005", length30: 12, volume: 22 } } });
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.data.blend.uspsNonstandard).toEqual({ enabled: false, length22: 5.01, length30: 12, volume: 22 });
    const bad = shippingSettingsSchema.safeParse({ ...base, blend: { ...base.blend, uspsNonstandard: { enabled: true, length22: -1, length30: 10, volume: 21 } } });
    expect(bad.success).toBe(false);
  });
});

describe("live quotes vs the rate chart with a nonstandard fee", () => {
  it("compares a USPS quote with the chart plus the fee", () => {
    // 301111-KH, 38 × 6 × 6 in.: live $16.03 vs chart $6.03 is the $10 fee, not a 166% gap
    expect(quoteDiffPct(16.03, 6.03, 10)).toBe(0);
    expect(quoteDiffPct(20, 10, 10)).toBe(0);
    expect(quoteDiffPct(16.03, 6.03)).toBe(165.8);
    expect(quoteDiffPct(null, 6.03, 10)).toBeNull();
    expect(quoteDiffPct(5, null)).toBeNull();
  });
  it("explains why a box pays it", () => {
    expect(uspsFeeReason(fee(38, 6, 6))).toBe('longest side 38" is over 30"');
    expect(uspsFeeReason(fee(20, 20, 12))).toBe("4,800 in³ is over 2 cubic feet");
  });
});

describe("USPS nonstandard fee on Mango's packages (Carrier choice)", () => {
  const base: ChoicePackage = { tracking: "T1", carrier: "USPS", service: "GROUND_ADVANTAGE", origin: "LV", zone: 5, actualWeight: 1.78, billedWeight: 2, cost: 8, shippedAt: null, po: null, so: null, marketplace: null, channel: null, reference: null, shipRef: null, destCompany: null, destState: null };
  const chart = [
    { service: "GROUND_ADVANTAGE", origin: "LV", zone: 5, weight: 2, amount: 7.53 },
    { service: "GROUND_COM", origin: "LV", zone: 5, weight: 2, amount: 11.23 },
    { service: "GROUND_RES", origin: "LV", zone: 5, weight: 2, amount: 15.64 },
  ];
  const mix = { resShare: { LV: 0.5 }, upsUplift: {}, upsUpliftByBand: {} };

  it("adds the fee to a USPS package's cost and to the USPS quote", () => {
    const [plain] = priceChoices([base], chart, mix);
    const [withFee] = priceChoices([{ ...base, uspsFee: 10 }], chart, mix);
    expect(plain).toMatchObject({ cost: 8, uspsQuote: 7.53, cheaper: "USPS" });
    expect(withFee).toMatchObject({ cost: 18, uspsQuote: 17.53, uspsFee: 10, cheaper: "UPS" });
  });

  it("raises the USPS alternative of a UPS package of the same box", () => {
    const ups = { ...base, tracking: "T2", carrier: "UPS" as const, service: "GROUND_COM", cost: 11.23 };
    const [plain] = priceChoices([ups], chart, mix);
    const [withFee] = priceChoices([{ ...ups, uspsFee: 10 }], chart, mix);
    expect(plain).toMatchObject({ cost: 11.23, uspsQuote: 7.53, extra: 3.7 });
    expect(withFee).toMatchObject({ cost: 11.23, uspsQuote: 17.53, extra: 0 });
  });

  it("only fees packages whose order holds one product with a qualifying box", () => {
    const orders = new Map([
      ["SO1", new Set(["LONG"])],
      ["SO2", new Set(["LONG", "SMALL"])],
      ["SO3", new Set(["SMALL"])],
    ]);
    const feeOf = (p: string) => (p === "LONG" ? 10 : 0);
    const { fees, mixed } = packageUspsFees(
      [{ tracking: "A", orderRef: "SO1" }, { tracking: "B", orderRef: "SO2" }, { tracking: "C", orderRef: "SO3" }, { tracking: "D", orderRef: null }, { tracking: "E", orderRef: "SO9" }],
      orders,
      feeOf,
    );
    expect([...fees]).toEqual([["A", 10]]);
    expect(mixed).toBe(1);
  });
});
