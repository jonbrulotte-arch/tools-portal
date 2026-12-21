import { describe, expect, it } from "vitest";
import { mixFrom } from "@/lib/shipping/blended-cost";
import { blendFor, rateOf } from "@/lib/shipping/blended-view";
import { billable, uspsNonstandardFee, USPS_NONSTANDARD_DEFAULTS } from "@/lib/shipping/dims";
import { billedBy, type ProductQuoteRow } from "@/lib/shipping/product-quote";
import { buildWalkthrough, zipSourcesFor, type WalkthroughInput, type ZoneEvidence } from "@/lib/shipping/walkthrough";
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

// matches the mix: LV zone 8 = 10 UPS + 30 USPS (25 by ZIP prefix, 5 by distance), LV zone 4 = 20 UPS, GV zone 4 = 5 UPS, GV zone 5 = 15 UPS
const evidence = (o: Partial<ZoneEvidence> = {}): ZoneEvidence => ({
  placed: [
    { origin: "LV", zone: 8, carrier: "UPS", source: "actual", count: 10 },
    { origin: "LV", zone: 8, carrier: "USPS", source: "ups-zip3", count: 25 },
    { origin: "LV", zone: 8, carrier: "USPS", source: "distance", count: 5 },
    { origin: "LV", zone: 4, carrier: "UPS", source: "actual", count: 20 },
    { origin: "GV", zone: 4, carrier: "UPS", source: "actual", count: 5 },
    { origin: "GV", zone: 5, carrier: "UPS", source: "actual", count: 15 },
  ],
  uspsReal: [
    { origin: "LV", zone: 8, uspsZone: 8, count: 24 },
    { origin: "LV", zone: 8, uspsZone: 7, count: 6 },
  ],
  uspsZones: { zoned: 30, noZip: 0, chart: "2026-10-01", hasZipColumn: true },
  chart: { loaded: true, effectiveDate: "2026-10-01" },
  quoteZipUspsZone: { LV: { "4": 4, "8": 7 }, GV: {} },
  ...o,
});

describe("SKU walk-through", () => {
  it("explains every step and lands on the blend's own cost", () => {
    const i = input();
    const w = buildWalkthrough(i);
    expect(w.steps.map((s) => s.id)).toEqual(["product", "billable", "usps-fee", "zips", "quotes", "warehouses", "zone-system", "zones", "residential", "carrier", "surcharges", "cells", "average", "expedited", "result"]);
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

  it("explains the zone system: UPS-zone columns, how USPS labels were placed, and how often USPS's real zone agrees", () => {
    const w = buildWalkthrough(input({ zoneEvidence: evidence() }));
    const z = w.steps.find((s) => s.id === "zone-system")!;
    expect(z.summary).toContain("The zone columns are UPS zones");
    expect(z.summary).toContain("83% by an exact ZIP-prefix match"); // 25 of 30
    expect(z.summary).toContain("80% of USPS labels landed in the column matching their real USPS zone"); // 24 of 30
    expect(z.rules!.map((r) => r.state)).toEqual(["used", "skipped", "used", "skipped", "skipped"]);
    const lv = z.tables![0];
    const zone8 = lv.rows.find((r) => r[0] === "8")!;
    expect(zone8.slice(1, 5)).toEqual(["10", "30", "25", "0"]);
    expect(zone8.at(-2)).toBe("6 (mostly USPS zone 7)");
    expect(z.warnings).toBeUndefined();
    // the zone mix splits UPS and USPS when the counts add up
    const mixStep = w.steps.find((s) => s.id === "zones")!;
    expect(mixStep.tables![0].columns.slice(0, 5)).toEqual(["Zone (UPS)", "Las Vegas, NV packages", "UPS", "USPS", "Zone share"]);
    expect(mixStep.tables![0].rows.find((r) => r[0] === "8")!.slice(1, 4)).toEqual(["40", "10", "30"]);
  });

  it("shows USPS's zone for each quote ZIP and marks where it differs from UPS's", () => {
    const zips = buildWalkthrough(input({ zoneEvidence: evidence() })).steps.find((s) => s.id === "zips")!.tables![0];
    expect(zips.columns.slice(0, 4)).toEqual(["Zone (UPS)", "Las Vegas, NV ZIP", "USPS zone", "Chosen because"]);
    expect(zips.rows.find((r) => r[0] === "8")![2]).toBe("7 *");
    expect(zips.rows.find((r) => r[0] === "4")![2]).toBe("4");
  });

  it("warns when there's no zone chart or no destination ZIP column, and still explains without evidence", () => {
    const z = buildWalkthrough(input({ zoneEvidence: evidence({ chart: { loaded: false, effectiveDate: null }, uspsZones: { zoned: 0, noZip: 30, chart: null, hasZipColumn: false } }) })).steps.find((s) => s.id === "zone-system")!;
    expect(z.warnings!.join(" ")).toContain("no USPS zone chart yet");
    expect(z.warnings!.join(" ")).toContain("no destination ZIP column");
    const bare = buildWalkthrough(input()).steps.find((s) => s.id === "zone-system")!;
    expect(bare.why.length).toBeGreaterThan(3);
    expect(bare.tables).toBeUndefined();
  });

  it("Step 5 breaks each live USPS quote into chart + nonstandard fee + other difference", () => {
    const q = buildWalkthrough(input()).steps.find((s) => s.id === "quotes")!;
    expect(q.summary).toContain("Every live USPS quote is $10.00 above the USPS chart");
    expect(q.why.join(" ")).toContain("Endicia prices this exact box");
    const usps = q.tables![0];
    expect(usps.columns).toEqual(["Zone", "Endicia live", "USPS chart", "Nonstandard fee", "Chart + fee", "Other difference", "Used in the blend"]);
    expect(usps.rows.find((r) => r[0] === "2")).toEqual(["2", "$20.00", "$10.00", "+$10.00", "$20.00", "$0.00", "$20.00 (live, fee already in it)"]);
    expect(usps.rows.find((r) => r[0] === "8")!.at(-1)).toBe("$26.00 (chart + fee)"); // the failed quote: chart + fee
    expect(q.tables![1].title).toContain("UPS Ground");
    expect(q.warnings!.join(" ")).not.toContain("may be missing");
  });

  it("Step 5 warns when live USPS quotes look like they lack the fee, and drops the fee columns for a box without one", () => {
    const base = input();
    const noFeeInQuote = base.quote.rows.map((r) => (r.carrier === "USPS" && r.live != null ? { ...r, live: r.chart } : r));
    const q = buildWalkthrough({ ...base, quote: { ...base.quote, rows: noFeeInQuote } }).steps.find((s) => s.id === "quotes")!;
    expect(q.warnings!.join(" ")).toContain("may be missing from Endicia's quote");
    const small = { length: 10, width: 6, height: 6 };
    const plain = buildWalkthrough({ ...base, product: { ...base.product, dims: small }, quote: { ...base.quote, rows: noFeeInQuote, uspsFee: { total: 0, parts: [], longest: 10, volume: 360 } } }).steps.find((s) => s.id === "quotes")!;
    expect(plain.tables![0].columns).not.toContain("Nonstandard fee");
    expect(plain.why.join(" ")).toContain("should match");
    expect(plain.tables![0].rows.find((r) => r[0] === "2")![3]).toBe("$0.00");
  });

  it("every table column has a plain-language explanation behind its ⓘ", () => {
    const w = buildWalkthrough(input({ zoneEvidence: evidence() }));
    for (const st of w.steps)
      for (const t of st.tables ?? []) {
        expect(t.columnHelp).toHaveLength(t.columns.length);
        t.columns.forEach((c, i) => expect(t.columnHelp![i], `${st.id}: ${c}`).toBeTruthy());
      }
    const zone = w.steps.find((s) => s.id === "zone-system")!.tables![0];
    expect(zone.columnHelp![zone.columns.indexOf("By ZIP prefix")]).toContain("3-digit destination ZIP prefix");
  });

  it("every step title, figure and rule has an explanation behind its ⓘ", () => {
    for (const w of [buildWalkthrough(input({ zoneEvidence: evidence() })), buildWalkthrough(input({}, null))]) {
      for (const st of w.steps) {
        expect(st.help, st.id).toBeTruthy();
        for (const f of st.figures ?? []) expect(f.help, `${st.id}: ${f.label}`).toBeTruthy();
        for (const r of st.rules ?? []) expect(r.help, `${st.id}: ${r.text}`).toBeTruthy();
      }
    }
  });

  it("names why each quote ZIP was chosen", () => {
    const z = zipSourcesFor(origins, { LV: { "2": "11111", "3": "22222", "4": "33333" } }, { LV: { "2": "11111" } }, { LV: { 3: "22222" } }, false);
    expect(z.LV).toMatchObject({ "2": "settings", "3": "report", "4": "distance", "5": "none" });
  });
});
