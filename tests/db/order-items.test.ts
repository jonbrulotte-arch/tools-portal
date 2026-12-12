import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { costReportXlsx } from "../helpers/cost-report";

const enabled = !!process.env.TEST_DATABASE_URL;

/**
 * Orders as the export has them: Mango's items and SO sit on one box of an order; the order's other boxes carry only
 * the ORD number in their UPS reference. One order has no items at all; one box is a warranty replacement.
 */
async function report() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("UPS and USPS");
  ws.addRow(["shipsource", "transactiondate", "trackingnumber", "weight", "billedweight", "zone", "transactionamount", "originzip", "destinationcity", "destinationstate", "ups_chargeclasscode", "ups_chargedescription", "reference1", "ups_pkgref5", "so_number", "items_array", "customer_number"]);
  for (let o = 0; o < 3; o++) {
    const so = `ORD100000${o}`;
    for (let b = 0; b < 2; b++) {
      const t = `1Z7963050000003${o}${b}`;
      // the first line of the first box has Mango's columns; every line has the UPS reference
      ws.addRow(["UPS", "2026-11-0" + (o + 1), t, "20", "20", "005", 15, "", "PHOENIX", "AZ", "FRT", "Ground Residential", `3-${so}-2:1`, "AMAZON-MERCH", b === 0 ? so : "", b === 0 ? `[{"Price": 153.98, "Item_ID": "41561", "Quantity": 2}]` : "", ""]);
      ws.addRow(["UPS", "", t, "", "", "005", 3, "", "", "", "FSC", "Fuel Surcharge", `3-${so}-2:1`, "AMAZON-MERCH", "", "", ""]);
    }
  }
  // an order the export has no items for (looked up on Mango's order search)
  ws.addRow(["UPS", "2026-11-05", "1Z79630500000040", "2", "2", "005", 9, "", "PHOENIX", "AZ", "FRT", "Ground Residential", "3-ORD2000001-2:1", "AMAZON-MERCH", "", "", ""]);
  // a warranty replacement: no SO, no items
  ws.addRow(["UPS", "2026-11-06", "1Z79630500000050", "2", "2", "005", 9, "", "PHOENIX", "AZ", "FRT", "Ground Residential", "0-WARRORD0034637-2:1", "STEELMAN-WEB", "", "", ""]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe.skipIf(!enabled)("cost report orders (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { processReport } = await import("@/lib/shipping/report");
  const { fillOrderItems } = await import("@/lib/shipping/mango-orders");
  const { withReportShipments } = await import("@/lib/shipping/product-shipments");
  const { blendContext, blendFor } = await import("@/lib/shipping/blended-view");
  const { loadMix } = await import("@/lib/shipping/blended-cost");
  const { loadBlendShipments } = await import("@/lib/shipping/blended-shipments");
  const { getSetting, setSetting } = await import("@/lib/settings");
  let reportId = "";

  beforeAll(async () => {
    await prisma.shippingReport.deleteMany();
    await prisma.productInventory.deleteMany({ where: { partNumber: { in: ["41561", "777"] } } });
    const s = await getSetting("shippingRates");
    // no real Mango lookups from the import itself: the test calls the search with a stand-in
    await setSetting("shippingRates", { mangoOrders: { ...s.mangoOrders, enabled: false }, blend: { ...s.blend, channels: { enabled: false, include: [] }, warranty: true } });
    reportId = (await prisma.shippingReport.create({ data: { fileName: "orders.xlsx" } })).id;
    await processReport(reportId, await report());
  });
  afterAll(async () => {
    const s = await getSetting("shippingRates");
    await setSetting("shippingRates", { mangoOrders: { ...s.mangoOrders, enabled: true }, blend: { ...s.blend, warranty: true } });
    await prisma.shippingReport.deleteMany();
  });

  it("keeps each box's order and the order's items", async () => {
    const boxes = await prisma.shippingPackage.findMany({ where: { reportId }, orderBy: { tracking: "asc" }, select: { tracking: true, orderRef: true, warranty: true } });
    expect(boxes.filter((b) => b.orderRef === "ORD1000000").map((b) => b.tracking)).toEqual(["1Z796305000000300", "1Z796305000000301"]);
    expect(boxes.find((b) => b.tracking === "1Z79630500000050")).toMatchObject({ orderRef: "WARRORD0034637", warranty: true });
    const items = await prisma.shippingOrderItem.findMany({ where: { reportId }, orderBy: { orderRef: "asc" } });
    expect(items.map((i) => [i.orderRef, i.partNumber, i.qty, i.source])).toEqual([
      ["ORD1000000", "41561", 2, "report"],
      ["ORD1000001", "41561", 2, "report"],
      ["ORD1000002", "41561", 2, "report"],
    ]);
  });

  it("a product's shipments are every box of its orders, from its warehouse", async () => {
    const { items, period } = await withReportShipments([], ["41561"]);
    expect(period).toBe("Nov 1 – Nov 6, 2026");
    expect(items[0].shipmentList).toHaveLength(6);
    expect(items[0].shipmentList.every((x) => x.source === "report" && x.origin === "LV" && x.qty === 2)).toBe(true);
    const ctx = await blendContext(["41561"]);
    const inv = ctx.inventory.get("41561")!;
    expect(inv.shipments).toEqual({ LV: 6 });
    expect(inv.shipmentCarriers).toEqual({ UPS: 6 });
    const b = blendFor(ctx, "41561", [], null);
    expect(b?.basis).toBe("shipments");
    expect(b?.label).toMatch(/From 6 of our UPS shipments \(Nov 1 – Nov 6, 2026\)/);
    const drill = await loadBlendShipments({ part: "41561", origins: ["LV"] });
    expect(drill.product.period).toBe("Nov 1 – Nov 6, 2026");
    expect(drill.product.shipments.map((x) => [x.tracking, x.paid, x.source, x.counted]).slice(0, 2)).toEqual([
      ["1Z796305000000320", 18, "report", "ours"],
      ["1Z796305000000321", 18, "report", "ours"],
    ]);
  });

  it("orders without items are looked up on Mango's order search", async () => {
    const s = await getSetting("shippingRates");
    await setSetting("shippingRates", { mangoOrders: { ...s.mangoOrders, enabled: true } });
    const asked: string[] = [];
    const stats = await fillOrderItems(reportId, async (so) => {
      asked.push(so);
      return [{ so, tracking: "1Z79630500000040", items: [{ partNumber: "777", qty: 1 }] }];
    });
    expect(asked).toEqual(["ORD2000001"]); // not the warranty order, nor the ones with items
    expect(stats).toMatchObject({ missing: 1, looked: 1, found: 1, failed: 0 });
    const { items } = await withReportShipments([], ["777"]);
    expect(items[0].shipmentList.map((x) => [x.tracking, x.source])).toEqual([["1Z79630500000040", "search"]]);
    const summary = (await prisma.shippingReport.findUniqueOrThrow({ where: { id: reportId } })).summary as { orderSearch?: unknown };
    expect(summary.orderSearch).toMatchObject({ found: 1 });
  });

  it("warranty replacements count in the warehouse mix only when Settings says so", async () => {
    const on = (await loadMix())!;
    const s = await getSetting("shippingRates");
    await setSetting("shippingRates", { blend: { ...s.blend, warranty: false } });
    const off = (await loadMix())!;
    expect(on.shipments - off.shipments).toBe(1);
    expect(off.filter).toBeUndefined();
    await setSetting("shippingRates", { blend: { ...s.blend, warranty: true } });
  });

  it("a report turns READY only after its packages and order items are saved", async () => {
    const id = (await prisma.shippingReport.create({ data: { fileName: "timing.xlsx" } })).id;
    const status = () => prisma.shippingReport.findUniqueOrThrow({ where: { id }, select: { status: true } }).then((r) => r.status);
    const seen: string[] = [];
    // note the report's status when each table is written, then write as usual
    for (const [name, table] of [["packages", prisma.shippingPackage], ["items", prisma.shippingOrderItem]] as const) {
      const write = table.createMany.bind(table) as (...a: unknown[]) => Promise<unknown>;
      vi.spyOn(table, "createMany").mockImplementation((async (...a: unknown[]) => {
        seen.push(`${name}:${await status()}`);
        return write(...a);
      }) as never);
    }
    try {
      await processReport(id, await report());
    } finally {
      vi.restoreAllMocks();
    }
    expect(seen).toEqual(["packages:RUNNING", "items:RUNNING"]);
    expect(await status()).toBe("READY");
    await prisma.shippingReport.delete({ where: { id } });
  });

  it("a report imported before order items were read keeps the inventory page's shipments", async () => {
    const older = (await prisma.shippingReport.create({ data: { fileName: "old.xlsx" } })).id;
    await processReport(older, await costReportXlsx());
    const { items, period } = await withReportShipments([], ["41561"]);
    expect(period).toBeNull();
    expect(items).toEqual([]);
  });
});
