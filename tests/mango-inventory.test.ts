import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { MangoLayoutError, parseInventoryPage, summarizeInventory, upsAccountOf } from "@/lib/shipping/mango-inventory-parse";

const page = readFileSync(path.join(__dirname, "fixtures", "mango-inventory-56831.html"), "utf8");
const UPS_ACCOUNTS = { "796305": "LV", W293F5: "LV", "9X0F56": "GV", "9X0F53": "GV" };

describe("Mango inventory page", () => {
  it("reads stock per site from the newest snapshot", () => {
    const p = parseInventoryPage(page, "56831");
    expect(p.sites).toEqual({ "0": { onHand: 0, allocated: 0 }, "1": { onHand: 0, allocated: 0 }, "3": { onHand: 1319, allocated: 16 } });
    expect(p.snapshotAt).toBe("11/19 - 05:32pm");
    expect(p.unitsLastMonth).toBe(189);
    expect(p.description).toBe("DEW-RAK-DXST4500 4ft 3-Shlf Indust Rack Yellow");
  });

  it("keeps shipped orders only, with the UPS account from the tracking number and this item's quantity", () => {
    const p = parseInventoryPage(page, "56831");
    expect(p.shipments).toEqual([
      { status: "Complete", tracking: "1Z9X0F530300000001", carrier: "GND", upsAccount: "9X0F53", qty: 1, marketplace: "amazon", po: "PO-TEST-0002", so: "S-ORD0000002", orderDate: "11/08/2026 01:31pm", shipDate: "2026-11-09 06:56:55", otherItems: [] },
      { status: "InvoiceComplete", tracking: "1Z9X0F560300000002", carrier: "GND", upsAccount: "9X0F56", qty: 2, marketplace: "hdsupply", po: "PO-TEST-0003", so: "S-ORD0000003", orderDate: "11/05/2026 10:45am", shipDate: "2026-11-06 10:14:21", otherItems: [] },
      { status: "InvoiceComplete", tracking: "0800000003", carrier: "ESTES", upsAccount: null, qty: 8, marketplace: "hdsupply", po: "PO-TEST-0004", so: "S-ORD0000004", orderDate: "11/04/2026 07:30am", shipDate: "2026-11-06 09:39:20", otherItems: [] },
    ]); // the untracked HD Supply order and the cancelled one are skipped
  });

  it("skips orders in Mango's list whose items don't include this one", () => {
    // the Amazon order's only item becomes another part: it isn't this product's shipment
    const other = page.replace("products/56831' target='_blank'>56831</a>&nbspQty:1", "products/56899' target='_blank'>56899</a>&nbspQty:1");
    const p = parseInventoryPage(other, "56831");
    expect(p.shipments.map((x) => x.tracking)).toEqual(["1Z9X0F560300000002", "0800000003"]);
    expect(p.skippedOtherItems).toBe(1);
    // an ID written without its leading zero still counts as this part
    expect(parseInventoryPage(page.replaceAll("products/56831' target='_blank'>56831</a>", "products/056831' target='_blank'>056831</a>"), "56831").shipments).toHaveLength(3);
  });

  it("maps sites and UPS accounts to warehouses (Buffalo ignored)", () => {
    const s = summarizeInventory(parseInventoryPage(page, "56831"), { "0": "LV", "3": "GV" }, UPS_ACCOUNTS);
    expect(s).toMatchObject({ stock: { LV: { onHand: 0, allocated: 0 }, GV: { onHand: 1319, allocated: 16 } }, shipments: { GV: 2 }, collectShipments: {}, pendingShipments: { GV: 2 }, shipmentCarriers: { "UPS pending": 2 }, otherShipments: 1 });
    // every shipment is kept for the drill-down, with how it was counted (the freight one couldn't be placed)
    expect(s.shipmentList.map((x) => [x.tracking, x.origin, x.kind, x.po])).toEqual([
      ["1Z9X0F530300000001", "GV", "UPS pending", "PO-TEST-0002"],
      ["1Z9X0F560300000002", "GV", "UPS pending", "PO-TEST-0003"],
      ["0800000003", null, null, "PO-TEST-0004"],
    ]);
  });

  it("places other carriers' shipments by the cost reports' tracking-number record", () => {
    const tracked = new Map([["0800000003", { origin: "LV", carrier: "USPS" }]]);
    const s = summarizeInventory(parseInventoryPage(page, "56831"), { "0": "LV", "3": "GV" }, UPS_ACCOUNTS, tracked);
    expect(s).toMatchObject({ shipments: { GV: 2, LV: 1 }, shipmentCarriers: { "UPS pending": 2, USPS: 1 }, otherShipments: 0 });
  });

  it("tells UPS shipments we paid for from collect/third-party ones, by the cost reports' record", () => {
    const tracked = new Map([
      ["1Z9X0F530300000001", { origin: "GV", carrier: "UPS", billing: "collect" }],
      ["0800000003", { origin: "LV", carrier: "USPS", billing: "prepaid" }],
    ]);
    const s = summarizeInventory(parseInventoryPage(page, "56831"), { "0": "LV", "3": "GV" }, UPS_ACCOUNTS, tracked);
    expect(s).toMatchObject({ shipments: { GV: 2, LV: 1 }, collectShipments: { GV: 1 }, shipmentCarriers: { "UPS collect": 1, "UPS pending": 1, USPS: 1 } });
  });

  it("refuses pages it doesn't recognise instead of reading zero stock", () => {
    expect(() => parseInventoryPage(page, "99999")).toThrow(/page is for item 56831/);
    expect(() => parseInventoryPage("<html><body>Item not found</body></html>", "56831")).toThrow(MangoLayoutError);
    expect(() => parseInventoryPage(page.replace(/Quantity Site/g, "Qty at site"), "56831")).toThrow(/no "Quantity Site" columns/);
    expect(() => parseInventoryPage(page.replace(/<th>Update Date<\/th>/, "<th>Updated</th>"), "56831")).toThrow(/no inventory snapshot table/);
  });

  it("reads the shipper account from UPS tracking numbers only", () => {
    expect(upsAccountOf("1Z9X0F530300000001")).toBe("9X0F53");
    expect(upsAccountOf("1z796305aa00000001")).toBe("796305");
    expect(upsAccountOf("9400100000000000000303")).toBeNull();
    expect(upsAccountOf("0800000003")).toBeNull();
  });
});
