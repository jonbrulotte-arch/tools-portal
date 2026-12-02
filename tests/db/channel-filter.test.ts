import { afterAll, beforeAll, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";

const enabled = !!process.env.TEST_DATABASE_URL;

/** A cost report from Las Vegas: Amazon USPS labels and a retailer's (LOWES-SFL) UPS packages, all light. */
async function report() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("UPS and USPS");
  const cols = ["shipsource", "transactiondate", "trackingnumber", "weight", "billedweight", "zone", "transactionamount", "originzip", "destinationcity", "destinationstate", "ups_chargeclasscode", "ups_chargedescription", "marketplace", "ups_pkgref5", "freight"];
  ws.addRow(cols);
  for (let i = 0; i < 30; i++) ws.addRow(["USPS", "2026-11-02", `94000000000000${String(i).padStart(2, "0")}`, "0.4", "", "", 6.1, "89113", "PHOENIX", "AZ", "", "", "Amazon", "", 0]);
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
  const { loadMix, uspsShareFor } = await import("@/lib/shipping/blended-cost");
  const { getSetting, setSetting } = await import("@/lib/settings");

  beforeAll(async () => {
    await prisma.shippingReport.deleteMany();
    const r = await prisma.shippingReport.create({ data: { fileName: "test.xlsx" } });
    await processReport(r.id, await report());
  });
  afterAll(async () => {
    const s = await getSetting("shippingRates");
    await setSetting("shippingRates", { blend: { ...s.blend, channels: { enabled: false, include: [] } } });
    await prisma.shippingReport.deleteMany();
  });

  it("keeps each UPS package's charges", async () => {
    const p = await prisma.shippingPackage.findFirstOrThrow({ where: { carrier: "UPS", channel: "LOWES-SFL" } });
    expect(p).toMatchObject({ channel: "LOWES-SFL", freight: 9.35, other: 3, customerFreight: null });
    expect(await prisma.shippingPackage.count({ where: { customerFreight: 9.49 } })).toBe(5);
  });

  it("off: every package counts; on: only the ticked channels shape the mix", async () => {
    const s = await getSetting("shippingRates");
    const off = (await loadMix())!;
    expect(off.filter).toBeUndefined();
    // the 5 expedited UPS packages count for the zone mix and warehouse split, not the carrier mix
    expect(off.shipments).toBe(60);
    expect(uspsShareFor(off, "LV", 0.4)).toBeCloseTo(30 / 55);
    expect(off.upsUplift.LV).toBeGreaterThan(0);

    await setSetting("shippingRates", { blend: { ...s.blend, channels: { enabled: true, include: ["amazon"] } } });
    const on = (await loadMix())!;
    expect(on.filter).toMatchObject({ applied: true, kept: 30, total: 60, chargesFiltered: false });
    expect(uspsShareFor(on, "LV", 0.4)).toBe(1);
    expect(on.shipments).toBe(30);
    // AMAZON-MERCH counted too: its expedited packages still stay out of the carrier mix
    await setSetting("shippingRates", { blend: { ...s.blend, channels: { enabled: true, include: ["amazon", "AMAZON-MERCH"] } } });
    const merch = (await loadMix())!;
    expect(merch.shipments).toBe(35);
    expect(uspsShareFor(merch, "LV", 0.4)).toBe(1);

    // nothing in the counted channels: no mix to price with
    await setSetting("shippingRates", { blend: { ...s.blend, channels: { enabled: true, include: ["nobody"] } } });
    expect(await loadMix()).toBeNull();
  });
});
