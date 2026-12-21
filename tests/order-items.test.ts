import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mergeItems, orderRefFrom, parseItemsArray } from "@/lib/shipping/order-items";
import { itemsForOrder } from "@/lib/shipping/mango-orders";
import { parseOrderSearch, stripPersonal } from "@/lib/shipping/mango-orders-parse";
import { MangoLayoutError } from "@/lib/shipping/mango-inventory-parse";
import { mergeShipments, periodLabel } from "@/lib/shipping/product-shipments";
import type { ShipmentRecord } from "@/lib/shipping/mango-inventory-parse";

describe("cost report orders", () => {
  it("finds a box's order: the SO, else ORD/WARRORD in its references", () => {
    expect(orderRefFrom("ORD3374102", [])).toEqual({ orderRef: "ORD3374102", warranty: false });
    expect(orderRefFrom(null, ["114-0329660-6953868", "3-ORD3374102-2:1"])).toEqual({ orderRef: "ORD3374102", warranty: false });
    expect(orderRefFrom("", ["ADA/570809", "0-WARRORD0034637-2:1"])).toEqual({ orderRef: "WARRORD0034637", warranty: true });
    expect(orderRefFrom(null, ["111-6082161-0797838", "DWG1151", null])).toBeNull();
  });

  it("reads the items array (part numbers and quantities, no prices)", () => {
    expect(parseItemsArray('[{"Price": "319.98", "Item_ID": "61082", "Quantity": 1}]')).toEqual([{ partNumber: "61082", qty: 1 }]);
    expect(parseItemsArray('[{"Price": 153.98, "Item_ID": "41561", "Quantity": "2", "OriginalItemNumber": "41561"}, {"Item_ID": "41561", "Quantity": 1}, {"Item_ID": "", "Quantity": 4}]')).toEqual([{ partNumber: "41561", qty: 3 }]);
    expect(parseItemsArray("not json")).toEqual([]);
    expect(parseItemsArray(null)).toEqual([]);
    expect(mergeItems([{ partNumber: "A", qty: NaN }])).toEqual([{ partNumber: "A", qty: 1 }]);
  });

  it("reads Mango's order search page without its address or customer name", () => {
    const html = readFileSync("tests/fixtures/mango-order-search.html", "utf8");
    expect(stripPersonal(html)).not.toContain("TEST STREET");
    const lines = parseOrderSearch(html);
    expect(lines).toEqual([{ so: "ORD3374102", tracking: "1Z9X0F530308185002", items: [{ partNumber: "94772", qty: 2 }] }]);
    expect(JSON.stringify(lines)).not.toMatch(/TEST PERSON|TESTVILLE|00000/);
    expect(itemsForOrder(lines, "ord3374102")).toEqual([{ partNumber: "94772", qty: 2 }]);
    expect(() => parseOrderSearch("<html>Please log in</html>")).toThrow(MangoLayoutError);
  });

  it("an empty search result has no lines", () => {
    const html = readFileSync("tests/fixtures/mango-order-search.html", "utf8").replace(/<tbody>[\s\S]*<\/tbody>/, "<tbody></tbody>");
    expect(parseOrderSearch(html)).toEqual([]);
  });

  it("adds the inventory page's newer and collect shipments to the report's, once each", () => {
    const s = (tracking: string, shipDate: string, kind = "UPS"): ShipmentRecord => ({ tracking, orderDate: null, shipDate, marketplace: null, po: null, so: null, qty: 1, otherItems: [], carrier: "UPS", origin: "GV", kind });
    const report = [{ ...s("1ZA", "2026-11-20"), source: "report" as const }];
    const inv = [s("1za", "2026-11-20"), s("1ZB", "2026-11-25"), s("1ZC", "2026-12-02"), s("1ZD", "2026-11-10", "UPS collect"), s("1ZE", "2026-11-28")];
    const merged = mergeShipments(report, inv, new Date("2026-11-30T21:56:17Z"), new Set(["1ZE"]));
    expect(merged.map((m) => [m.tracking, m.source])).toEqual([
      ["1ZA", "report"],
      ["1ZC", "inventory"], // after the report ends
      ["1ZD", "inventory"], // collect: never in the report
    ]);
    expect(periodLabel(new Date("2026-08-30T00:00:00Z"), new Date("2026-11-30T21:56:17Z"))).toBe("Aug 30 – Nov 30, 2026");
  });
});
