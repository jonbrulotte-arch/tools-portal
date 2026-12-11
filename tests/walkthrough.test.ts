import { describe, expect, it } from "vitest";
import { mixFrom } from "@/lib/shipping/blended-cost";
import { blendFor, rateOf } from "@/lib/shipping/blended-view";
import { billable, uspsNonstandardFee, USPS_NONSTANDARD_DEFAULTS } from "@/lib/shipping/dims";
import { billedBy, type ProductQuoteRow } from "@/lib/shipping/product-quote";
import { buildWalkthrough, zipSourcesFor, type WalkthroughInput } from "@/lib/shipping/walkthrough";
import type { ItemInventory } from "@/lib/shipping/mango-inventory";
import { ZONES } from "@/lib/shipping/weights";

const origins = [
  { code: "LV", name: "Las Vegas, NV", zip: "89115" },
  { code: "GV", name: "Groveport, OH", zip: "43125" },
];
const rows = [
  { origin: "LV", zone: 8, carrier: "USPS", service: "GROUND_ADVANTAGE", weight: 2, count: 30 },
  { origin: "LV", zone: 8, carrier: "UPS", service: "GROUND_RES", weight: 2, count: 10 },
  { origin: "LV", zone: 4, carrier: "UPS", service: "GROUND_COM", weight: 2, count: 20 },
  { origin: "GV", zone: 4, carrier: "UPS", service: "GROUND_COM", weight: 3, count: 5 },
  { origin: "GV", zone: 5, carrier: "UPS", service: "GROUND_RES", weight: 3, count: 15 },
];
const charges = {
  LV: { packages: 30, freight: 80, fuel: 15, residential: 5, weightHandling: 0, other: 10 },
  GV: { packages: 20, freight: 500, fuel: 100, residential: 0, weightHandling: 0, other: 30 },
};
const mix = mixFrom(rows, { reportId: "r", dateFrom: "2026-11-01T00:00:00Z", dateTo: "2026-11-30T00:00:00Z" }, { blend: { carrierMethod: "actual-mix", upsSurcharges: true, upsQuotesIncludeFuel: true }, upsCharges: charges });

const inv = (o: Partial<ItemInventory> = {}): ItemInventory => ({ partNumber: "P1", description: null, stock: {}, shipments: {}, shipmentCarriers: {}, collectShipments: {}, pendingShipments: {}, shipmentList: [], otherShipments: 0, unitsLastMonth: null, snapshotAt: null, fetchedAt: "2026-12-01T00:00:00Z", error: null, ...o });

/** Quotes for every warehouse/zone; USPS zone 8 from LV failed (chart used), so the long box's fee goes on it. */
function quoteRows(): ProductQuoteRow[] {
  const out: ProductQuoteRow[] = [];
  for (const o of origins)
    for (const zone of ZONES)
      for (const [carrier, service, base] of [["USPS", "GROUND_ADVANTAGE", 8], ["UPS", "GROUND_COM", 9], ["UPS", "GROUND_RES", 12]] as const) {
        const failed = o.code === "LV" && zone === 8 && service === "GROUND_ADVANTAGE";
        const chart = base + zone;
        out.push({ origin: o.code, zone, destZip: `9${zone}000`, carrier, service, live: failed ? null : chart + (carrier === "USPS" ? 10 : 0), listAmount: null, negotiated: null, error: failed ? "Timed out" : null, chart, chartWeight: 2, diffPct: 0 });
      }
  return out;
}

function input(over: Partial<WalkthroughInput> = {}, item: ItemInventory | null = inv({ stock: { LV: { onHand: 5, allocated: 0 } } })): WalkthroughInput {
  const dims = { length: 38, width: 6, height: 6 };
  const q = quoteRows();
  const bill = billedBy(billable(1.78, dims), q);
  const blend = blendFor({ mix, origins, inventory: new Map() }, "P1", q.map(rateOf), { ups: bill.ups, usps: bill.usps }, item, dims);
  return {
    partNumber: "P1",
    product: { name: "Long part", weight: 1.78, dims, source: "primary", fromFallback: [] },
    quote: { mode: "live", run: { id: "run1", mode: "live", createdAt: "2026-12-01T00:00:00Z" }, billable: bill, rows: q, uspsFee: uspsNonstandardFee(dims, USPS_NONSTANDARD_DEFAULTS) },
    blend,
    mix,
    inventory: item,
    origins,
    zipSources: zipSourcesFor(origins, { LV: { "2": "92000" } }, { LV: { "2": "92000" } }, {}, true),
    quotedAt: "2026-12-11T12:00:00Z",
    ...over,
  };
}

describe("SKU walk-through", () => {
  it("explains every step and lands on the blend's own cost", () => {
    const i = input();
    const w = buildWalkthrough(i);
    expect(w.steps.map((s) => s.id)).toEqual(["product", "billable", "usps-fee", "zips", "quotes", "warehouses", "zones", "residential", "carrier", "surcharges", "cells", "average", "expedited", "result"]);
    expect(w.steps.map((s) => s.n)).toEqual(w.steps.map((_, k) => k + 1));
    expect(w.cost).toBe(`$${i.blend!.cost!.toFixed(2)}`);
    expect(w.steps.at(-1)!.result).toBe(w.cost);
  });

  it("recomputes every cell exactly as the blend does (no mismatch warning)", () => {
    const w = buildWalkthrough(input());
    const cells = w.steps.find((s) => s.id === "cells")!;
    expect(cells.warnings).toBeUndefined();
    expect(cells.tables![0].rows).toHaveLength(input().blend!.cells.length);
    // the chart-priced USPS cell carries the fee
    expect(cells.tables![0].rows.find((r) => r[0] === "Las Vegas, NV" && r[1] === "8")![3]).toBe("$26.00 (chart + fee)");
  });

  it("marks the warehouse rule that decided", () => {
    const w = buildWalkthrough(input());
    const rules = w.steps.find((s) => s.id === "warehouses")!.rules!;
    expect(rules.map((r) => r.state)).toEqual(["skipped", "used", "later", "later", "later"]);
    const company = buildWalkthrough(input({}, null)).steps.find((s) => s.id === "warehouses")!.rules!;
    expect(company.at(-1)!.state).toBe("used");
  });

  it("explains the USPS fee: counted once, added only to chart prices", () => {
    const s = buildWalkthrough(input()).steps.find((x) => x.id === "usps-fee")!;
    expect(s.summary).toContain("$10.00");
    expect(s.summary).toContain("added to 1 USPS price");
  });

  it("billable weight working shows the UPS ÷139 and USPS rules", () => {
    const s = buildWalkthrough(input()).steps.find((x) => x.id === "billable")!;
    expect(s.formula![0]).toContain("38 × 6 × 6 = 1,368 in³ ÷ 139");
    expect(s.formula![2]).toContain("not over 1,728");
  });

  it("stops after the quotes when there's no cost report", () => {
    const w = buildWalkthrough(input({ blend: null, mix: null }));
    expect(w.cost).toBeNull();
    expect(w.steps.at(-1)!.id).toBe("no-blend");
  });

  it("names why each quote ZIP was chosen", () => {
    const z = zipSourcesFor(origins, { LV: { "2": "11111", "3": "22222", "4": "33333" } }, { LV: { "2": "11111" } }, { LV: { 3: "22222" } }, false);
    expect(z.LV).toMatchObject({ "2": "settings", "3": "report", "4": "distance", "5": "none" });
  });
});
