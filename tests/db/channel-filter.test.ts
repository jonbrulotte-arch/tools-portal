import { afterAll, beforeAll, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";

const enabled = !!process.env.TEST_DATABASE_URL;

/** A cost report from Las Vegas: Amazon USPS labels and a retailer's (LOWES-SFL) UPS packages, all light. */
async function report() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("UPS and USPS");
  const cols = ["shipsource", "transactiondate", "trackingnumber", "weight", "billedweight", "zone", "transactionamount", "originzip", "destinationcity", "destinationstate", "ups_chargeclasscode", "ups_chargedescription", "marketplace", "ups_pkgref5", "freight", "customer_number"];
  ws.addRow(cols);
  for (let i = 0; i < 30; i++) ws.addRow(["USPS", "2026-11-02", `94000000000000${String(i).padStart(2, "0")}`, "0.4", "", "", 6.1, "89113", "PHOENIX", "AZ", "", "", "Amazon", "", 0, "AMAZON-MERCH"]);
  // Amazon orders whose customer paid for expedited shipping: they went UPS by the customer's choice
  for (let i = 0; i < 5; i++) {
    const t = `1Z79630500000002${String(i).padStart(2, "0")}`;
    ws.addRow(["UPS", "2026-11-03", t, "0.3", "1", "005", 9.35, "", "PHOENIX", "AZ", "FRT", "Ground Residential", "Amazon", "AMAZON-MERCH", 9.49]);
    ws.addRow(["UPS", "", t, "", "", "005", 2, "", "", "", "FSC", "Fuel Surcharge", "Amazon", "AMAZON-MERCH", 9.49]);
  }
  for (let i = 0; i < 25; i++) {
    const t = `1Z79630500000001${String(i).padStart(2, "0")}`;
    ws.addRow(["UPS", "2026-11-01", t, "0.3", "1", "005", 9.35, "", "PHOENIX", "AZ", "FRT", "Ground Residential", "", "LOWES-SFL"]);
    ws.addRow(["UPS", "", t, "", "", "005", 3, "", "", "", "ACC", "Delivery Area Surcharge", "", "LOWES-SFL"]);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe.skipIf(!enabled)("channel filter (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { processReport } = await import("@/lib/shipping/report");
  const { customerPaidFor, loadMix, uspsShareFor } = await import("@/lib/shipping/blended-cost");
  const { realityHistory } = await import("@/lib/shipping/blended-view");
  const { getSetting, setSetting } = await import("@/lib/settings");

  beforeAll(async () => {
    await prisma.shippingReport.deleteMany();
    const r = await prisma.shippingReport.create({ data: { fileName: "test.xlsx" } });
    await processReport(r.id, await report());
  });
  afterAll(async () => {
    const s = await getSetting("shippingRates");
    await setSetting("shippingRates", { blend: { ...s.blend, channels: { enabled: false, include: [] }, expedited: "net" } });
    await prisma.shippingReport.deleteMany();
  });

  it("keeps each UPS package's charges", async () => {
    const p = await prisma.shippingPackage.findFirstOrThrow({ where: { carrier: "UPS", channel: "LOWES-SFL" } });
    expect(p).toMatchObject({ channel: "LOWES-SFL", freight: 9.35, other: 3, customerFreight: null });
    expect(await prisma.shippingPackage.count({ where: { customerFreight: 9.49 } })).toBe(5);
  });

  it("off: every package counts; on: only the ticked channels shape the mix", async () => {
    const s = { ...(await getSetting("shippingRates")) };
    s.blend = { ...s.blend, expedited: "exclude" };
    await setSetting("shippingRates", { blend: s.blend });
    const off = (await loadMix())!;
    expect(off.filter).toBeUndefined();
    // "exclude": the 5 expedited UPS packages count for the zone mix and warehouse split, not the carrier mix
    expect(off.shipments).toBe(60);
    expect(uspsShareFor(off, "LV", 0.4)).toBeCloseTo(30 / 55);
    expect(off.upsUplift.LV).toBeGreaterThan(0);

    // the channel is UPS reference 5, else Customer_Number: Amazon's USPS labels and UPS packages are both AMAZON-MERCH
    await setSetting("shippingRates", { blend: { ...s.blend, channels: { enabled: true, include: ["amazon-merch"] } } });
    const on = (await loadMix())!;
    expect(on.filter).toMatchObject({ applied: true, kept: 35, total: 60, chargesFiltered: true });
    expect(on.shipments).toBe(35);
    // its 5 UPS packages were expedited (customer paid): left out of the carrier mix
    expect(uspsShareFor(on, "LV", 0.4)).toBe(1);
    // the marketplace name alone isn't a channel
    await setSetting("shippingRates", { blend: { ...s.blend, channels: { enabled: true, include: ["Amazon"] } } });
    // nothing in the ticked channels: every package counts, and the filter says it isn't applied
    const none = (await loadMix())!;
    expect(none.filter).toMatchObject({ applied: false, reason: "no-match" });
    expect(none.shipments).toBe(60);
  });

  it("counts expedited packages per the method in the mix and the reality check's paid side", async () => {
    const s = await getSetting("shippingRates");
    const paidTotal = async (m: "net" | "full" | "exclude", channels = { enabled: false, include: [] as string[] }) => {
      await setSetting("shippingRates", { blend: { ...s.blend, channels, expedited: m } });
      const mix = (await loadMix())!;
      const h = await realityHistory(mix.reportId, mix);
      return { mix, ...h, count: h.history.reduce((a, x) => a + x.count, 0), total: h.history.reduce((a, x) => a + x.total, 0) };
    };
    const ex = await paidTotal("exclude");
    expect(ex).toMatchObject({ expedited: 5, count: 55 });
    const full = await paidTotal("full");
    expect(full).toMatchObject({ expedited: 5, count: 60 });
    expect(uspsShareFor(full.mix, "LV", 0.4)).toBeCloseTo(30 / 60);
    expect(customerPaidFor(full.mix, "LV", 0.4)).toBe(0);
    // "net": same packages as full, less the 5 × $9.49 customers paid, spread over the band's 60 packages in the model
    const net = await paidTotal("net");
    expect(net).toMatchObject({ expedited: 5, count: 60, customerPaid: 47.45 });
    expect(net.total).toBeCloseTo(full.total - 47.45);
    expect(uspsShareFor(net.mix, "LV", 0.4)).toBeCloseTo(30 / 60);
    expect(customerPaidFor(net.mix, "LV", 0.4)).toBeCloseTo(47.45 / 60);
    // per channel too: AMAZON-MERCH's 35 packages carry all of it, LOWES-SFL's 25 none
    expect(net.mix.channelPaid?.["amazon-merch"]?.LV.n[0]).toBe(35);
    expect(net.mix.channelPaid?.["lowes-sfl"]?.LV.paid[0]).toBe(0);
    expect(full.mix.channelPaid).toBeUndefined();
    // with the channel filter: only AMAZON-MERCH's 35 packages
    const amazon = await paidTotal("net", { enabled: true, include: ["amazon-merch"] });
    expect(amazon.count).toBe(35);
    expect(customerPaidFor(amazon.mix, "LV", 0.4)).toBeCloseTo(47.45 / 35);
    expect(Object.keys(amazon.mix.channelPaid ?? {})).toEqual(["amazon-merch"]);
  });

  it("doesn't filter a report imported before USPS labels had a channel", async () => {
    const s = await getSetting("shippingRates");
    await prisma.shippingPackage.updateMany({ where: { carrier: "USPS" }, data: { channel: null } });
    await setSetting("shippingRates", { blend: { ...s.blend, channels: { enabled: true, include: ["amazon-merch", "ebay"] } } });
    const stale = (await loadMix())!;
    expect(stale.filter).toMatchObject({ applied: false, reason: "reimport" });
    expect(stale.shipments).toBe(60);
  });
});
