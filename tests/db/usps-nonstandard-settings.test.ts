import { describe, expect, it } from "vitest";

const enabled = !!process.env.TEST_DATABASE_URL;

describe.skipIf(!enabled)("USPS nonstandard fee settings (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { getSetting, SETTING_DEFAULTS } = await import("@/lib/settings");
  const store = (value: object) => prisma.setting.upsert({ where: { key: "shippingRates" }, create: { key: "shippingRates", value }, update: { value } });

  it("gives settings saved before the fees existed the defaults, and keeps edited ones", async () => {
    const { uspsNonstandard: _drop, ...oldBlend } = SETTING_DEFAULTS.shippingRates.blend;
    void _drop;
    await store({ ...SETTING_DEFAULTS.shippingRates, blend: oldBlend });
    expect((await getSetting("shippingRates")).blend.uspsNonstandard).toEqual({ enabled: true, length22: 4.5, length30: 10, volume: 21 });
    await store({ ...SETTING_DEFAULTS.shippingRates, blend: { ...oldBlend, uspsNonstandard: { enabled: false, length22: 5 } } });
    expect((await getSetting("shippingRates")).blend.uspsNonstandard).toEqual({ enabled: false, length22: 5, length30: 10, volume: 21 });
    await prisma.setting.delete({ where: { key: "shippingRates" } });
  });
});
