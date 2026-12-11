import { describe, expect, it } from "vitest";
import { storedDims, USPS_NONSTANDARD_DEFAULTS, uspsNonstandardFee } from "@/lib/shipping/dims";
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
