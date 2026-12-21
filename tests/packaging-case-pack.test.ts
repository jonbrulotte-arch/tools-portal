import { describe, expect, it, vi } from "vitest";
import { caseCoreOf, caseLabel, expandItems, mapPackagingProduct, mapPage, parseCaseSku, resolveCasePack } from "@/lib/packaging/mapping";
import { toProduct } from "@/lib/packaging/data";
import { packIn, type Packaging, type Product, type ShippingMethod } from "@/lib/packaging/engine";
import { analyzeCatalog } from "@/lib/packaging/report";
import { SETTING_DEFAULTS } from "@/lib/settings";

const sf = SETTING_DEFAULTS.packagingConfigurator.salsify;
const f = sf.fields;
const c = sf.casePack;

// 00062 as Salsify has it: one box 4.5 × 3.5 × 1.15 in, 0.46 lb; inner carton of 24, master of 96
const core: Record<string, unknown> = {
  "Item Name": { "en-US": "Yellow Tire Marking Crayons, Box of 12" },
  "UPC Length (Inches)": "4.50",
  "UPC Width (Inches)": "3.50",
  "UPC Height (Inches)": "1.15",
  "UPC Weight (Pounds)": "0.46",
  "Inventory Status": "Active",
  "Inner Carton Quantity": "24",
  "Inner Carton Length (Inches)": "9.10",
  "Inner Carton Width (Inches)": "7.50",
  "Inner Carton Height (Inches)": "7.30",
  "Inner Carton Weight (Pounds)": "10.40",
  "Master Carton Quantity": "96",
  "Master Carton Length (Inches)": "15.70",
  "Master Carton Width (Inches)": "10.40",
  "Master Carton Height (Inches)": "15.50",
  "Master Carton Weight (Pounds)": "43.03",
};
// a case SKU's own (stale) size must not be used
const caseRecord = (qty: number): Record<string, unknown> => ({
  "Item Name": { "en-US": `Crayons (${qty}-Pack)` },
  "UPC Length (Inches)": "4.3",
  "UPC Width (Inches)": "3.5",
  "UPC Height (Inches)": "10",
  "UPC Weight (Pounds)": "4.6",
  "Inventory Status": "Case Pack Program",
  "Shipping Length (Inches)": "4.3",
  "Shipping Width (Inches)": "3.5",
  "Shipping Height (Inches)": "10",
  "Shipping Weight (Pounds)": "4.6",
});
const resolve = (id: string, record: Record<string, unknown>, coreRecord: Record<string, unknown> | null) => resolveCasePack(mapPackagingProduct(id, record, f), record, coreRecord, f, c);

describe("Case Pack Program SKUs", () => {
  it("reads <core>-CASE-<qty>", () => {
    expect(parseCaseSku("00062-CASE-10")).toEqual({ core: "00062", qty: 10 });
    expect(parseCaseSku("AB-12-case-3")).toEqual({ core: "AB-12", qty: 3 });
    expect(parseCaseSku("00062")).toBeNull();
    expect(parseCaseSku("00062-CASE-")).toBeNull();
    expect(parseCaseSku("00062-CASE-0")).toBeNull();
    expect(parseCaseSku("00062-CASE-10A")).toBeNull();
  });

  it("only treats records with the Case Pack Program status as case packs", () => {
    expect(caseCoreOf("00062-CASE-10", caseRecord(10), c)).toBe("00062");
    expect(caseCoreOf("00062-CASE-10", { ...caseRecord(10), "Inventory Status": "Active" }, c)).toBeNull();
    expect(caseCoreOf("00062-CASE-10", caseRecord(10), { ...c, statusValue: "" })).toBeNull();
    const plain = resolve("00062-CASE-10", { ...caseRecord(10), "Inventory Status": "Active" }, core);
    expect(plain).toMatchObject({ length: 4.3, height: 10, weight: 4.6, caseOf: null, caseSource: null });
  });

  it("uses the inner carton when the quantity matches, shipped as is", () => {
    const p = resolve("00062-CASE-24", caseRecord(24), core);
    expect(p).toMatchObject({ partNumber: "00062-CASE-24", name: "Crayons (24-Pack)", length: 9.1, width: 7.5, height: 7.3, weight: 10.4, shipsOwn: true, caseOf: "00062", caseQty: 24, caseSource: "INNER", error: null });
    // its current shipping size stays its own
    expect(p.packedHeight).toBe(10);
  });

  it("uses the master carton when the quantity matches", () => {
    expect(resolve("00062-CASE-96", caseRecord(96), core)).toMatchObject({ length: 15.7, width: 10.4, height: 15.5, weight: 43.03, shipsOwn: true, caseSource: "MASTER" });
  });

  it("prefers the inner carton when both quantities match", () => {
    expect(resolve("00062-CASE-24", caseRecord(24), { ...core, "Master Carton Quantity": "24" })).toMatchObject({ caseSource: "INNER", weight: 10.4 });
  });

  it("falls back to units when the matching carton is missing a size", () => {
    expect(resolve("00062-CASE-24", caseRecord(24), { ...core, "Inner Carton Weight (Pounds)": "" })).toMatchObject({ caseSource: "UNITS", length: 4.5, weight: 0.46, shipsOwn: false });
  });

  it("sizes any other quantity as that many units of the core SKU", () => {
    expect(resolve("00062-CASE-10", caseRecord(10), core)).toMatchObject({ length: 4.5, width: 3.5, height: 1.15, weight: 0.46, shipsOwn: false, caseOf: "00062", caseQty: 10, caseSource: "UNITS", error: null });
  });

  it("flags the case when the core SKU can't be used", () => {
    const missing = resolve("00062-CASE-10", caseRecord(10), null);
    expect(missing).toMatchObject({ height: null, weight: null, caseOf: "00062", error: "Case pack of 00062: 00062 isn't in Salsify" });
    const noWeight = resolve("00062-CASE-10", caseRecord(10), { ...core, "UPC Weight (Pounds)": "" });
    expect(noWeight.error).toMatch(/^Case pack of 00062: Salsify has no weight/);
    expect(noWeight.weight).toBeNull();
    const badSku = resolve("00062-CS10", caseRecord(10), core);
    expect(badSku.error).toMatch(/isn't in the <core SKU>-CASE-<quantity> form/);
  });

  it("maps a page, using cores on the page and reading each other core once", async () => {
    const readCore = vi.fn(async (id: string) => (id === "00062" ? core : null));
    const cache = new Map<string, Record<string, unknown> | null>();
    const page = [
      { id: "00062-CASE-10", record: caseRecord(10) },
      { id: "00062-CASE-24", record: caseRecord(24) },
      { id: "99999-CASE-2", record: caseRecord(2) },
    ];
    const out = await mapPage(page, sf, readCore, cache);
    expect(out.map((p) => p.caseSource)).toEqual(["UNITS", "INNER", null]);
    expect(out[2].error).toBe("Case pack of 99999: 99999 isn't in Salsify");
    expect(readCore).toHaveBeenCalledTimes(2);
    await mapPage([{ id: "00062-CASE-96", record: caseRecord(96) }], sf, readCore, cache);
    expect(readCore).toHaveBeenCalledTimes(2);
    // a core on the same page isn't read
    const onPage = vi.fn(async () => null);
    const out2 = await mapPage([{ id: "00062-CASE-10", record: caseRecord(10) }, { id: "00062", record: core }], sf, onPage, new Map());
    expect(onPage).not.toHaveBeenCalled();
    expect(out2[0].caseSource).toBe("UNITS");
  });

  const row = (p: ReturnType<typeof resolve>) => ({ ...p, caseOf: p.caseOf ?? null, caseQty: p.caseQty ?? null, caseSource: p.caseSource ?? null });

  it("analyses a units case as that many units, and expands orders", () => {
    const unitsCase = toProduct(row(resolve("00062-CASE-10", caseRecord(10), core)))!;
    const carton = toProduct(row(resolve("00062-CASE-24", caseRecord(24), core)))!;
    expect(unitsCase.caseUnits).toBe(10);
    expect(carton.caseUnits).toBeNull();
    expect(expandItems([{ product: unitsCase, quantity: 2 }, { product: carton, quantity: 3 }]).map((i) => i.quantity)).toEqual([20, 3]);
    expect(caseLabel(unitsCase)).toBe("10 × 00062");
    expect(caseLabel(carton)).toBe("Inner carton of 24 (00062)");

    const s = { dimDivisor: 139, packEfficiency: 0.7, ltlThreshold: 150, fitClearance: 0.5 };
    const box: Packaging = { id: "box", name: "Box 12x10x8", type: "box", height: 8, width: 10, length: 12, maxHeight: null, maxWeight: 30, tareWeight: 0.5 };
    const ups: ShippingMethod = { id: "ups", name: "UPS Ground", minWeight: 0, maxWeight: 150, dimDivisor: null, dimThreshold: null, isLtl: false, rates: [{ maxWeight: 70, rate: 10 }] };
    const coreProduct: Product = { ...unitsCase, partNumber: "00062", caseOf: null, caseQty: null, caseUnits: null, caseSource: null };
    const expected = packIn([{ product: coreProduct, quantity: 10 }], box, s, [ups])!;
    return analyzeCatalog([unitsCase, carton], [box], [ups], s).then((report) => {
      const [u, k] = report.results;
      expect(u).toMatchObject({ partNumber: "00062-CASE-10", packagingName: "Box 12x10x8", actualWeight: expected.actualWeight, caseOf: "00062", caseQty: 10, caseSource: "UNITS" });
      expect(u.actualWeight).toBeCloseTo(4.6 + 0.5, 5);
      expect(k).toMatchObject({ packagingName: "Ships in own packaging", actualWeight: 10.4, shippedDims: { height: 7.3, width: 7.5, length: 9.1 }, caseSource: "INNER" });
    });
  });
});

describe("Case packs in the packaging review", () => {
  it("calls a units case's package undersized when it's smaller than its units", async () => {
    const { reviewProduct } = await import("@/lib/packaging/review");
    const s = { dimDivisor: 139, packEfficiency: 0.7, ltlThreshold: 150, fitClearance: 0.5 };
    const p: Product = { partNumber: "00062-CASE-10", name: "x", height: 1.15, width: 3.5, length: 4.5, weight: 0.46, foldable: false, shipsOwn: false, caseOf: "00062", caseQty: 10, caseUnits: 10, caseSource: "UNITS", packed: { height: 10, width: 3.5, length: 4.3, weight: 4.6 } };
    const rec = { name: "Box", shippedDims: { height: 8, width: 10, length: 12 }, actualWeight: 5.1 };
    expect(reviewProduct(p, rec, [], s, []).verdict).toBe("undersized");
    expect(reviewProduct({ ...p, packed: { height: 11.5, width: 3.5, length: 4.5, weight: 4.6 } }, rec, [], s, []).verdict).not.toBe("undersized");
  });
});
