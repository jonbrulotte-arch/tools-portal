import { describe, expect, it } from "vitest";
import { adjustInventory, counts, customerLabel, expeditedMethod, includedChannels, packageChannel, shipmentChannel } from "@/lib/shipping/channel-filter";
import { aggFromPackages, blendedCost, channelPaidFor, customerPaidFor, expeditedCredit, mixFrom, ownUspsShare, realityCheck, uspsShareFor, type PackageForMix, type WarehouseShare } from "@/lib/shipping/blended-cost";
import { shippingSettingsSchema } from "@/lib/shipping/settings-schema";
import { historyFromPackages } from "@/lib/shipping/blended-view";
import { SETTING_DEFAULTS } from "@/lib/settings";
import type { ShipmentRecord } from "@/lib/shipping/mango-inventory-parse";

// the report's channel (UPS reference 5, else Customer_Number); `marketplace` here only seeds it, as Customer_Number would
const pkg = (o: Partial<PackageForMix>): PackageForMix => {
  const p = { origin: "GV", zone: 4, carrier: "USPS", service: "GROUND_ADVANTAGE", billedWeight: 0.5, channel: null, marketplace: "Amazon", freight: null, fuel: null, residential: null, weightHandling: null, other: null, customerFreight: null, ...o };
  return { ...p, channel: p.channel ?? p.marketplace };
};
const ups = (o: Partial<PackageForMix>) => pkg({ carrier: "UPS", service: "GROUND_RES", billedWeight: 1, marketplace: null, freight: 10, fuel: 2, residential: 3, weightHandling: 0, other: 1, ...o });

describe("channel filter", () => {
  it("is off unless enabled with something ticked", () => {
    expect(SETTING_DEFAULTS.shippingRates.blend.channels).toEqual({ enabled: false, include: [] });
    expect(includedChannels(undefined)).toBeNull();
    expect(includedChannels({ enabled: false, include: ["Amazon"] })).toBeNull();
    expect(includedChannels({ enabled: true, include: [] })).toBeNull();
    expect([...includedChannels({ enabled: true, include: [" Amazon ", "walmart-MP"] })!]).toEqual(["amazon", "walmart-mp"]);
  });

  it("matches a package by its channel (UPS reference 5, else Customer_Number), ignoring capitals; no channel never counts", () => {
    const set = includedChannels({ enabled: true, include: ["Amazon", "Ebay"] });
    expect(packageChannel({ channel: "LOWES-SFL" })).toBe("LOWES-SFL");
    expect(packageChannel({ channel: null })).toBeNull();
    expect(counts(set, "AMAZON")).toBe(true);
    expect(counts(set, "LOWES-SFL")).toBe(false);
    expect(counts(set, null)).toBe(false);
    expect(counts(null, null)).toBe(true); // no filter: everything counts
  });

  it("rebuilds the mix from the counted packages only (00321: Groveport's light UPS is retail channels)", () => {
    const rows = [
      ...Array.from({ length: 30 }, () => pkg({})), // our Amazon USPS
      ...Array.from({ length: 40 }, () => ups({ channel: "LOWES-SFL", other: 5 })), // a retailer's routing guide
      ...Array.from({ length: 2 }, () => ups({ marketplace: "Ebay" })),
      pkg({ marketplace: null }), // no channel
    ];
    const meta = { reportId: "r", dateFrom: null, dateTo: null };
    const blend = { carrierMethod: "actual-mix" as const, upsSurcharges: true, upsQuotesIncludeFuel: true };
    const all = aggFromPackages(rows, null);
    expect(all.kept).toBe(73);
    expect(uspsShareFor(mixFrom(all.agg, meta, { blend }), "GV", 0.5)).toBeCloseTo(31 / 73);
    const ours = aggFromPackages(rows, includedChannels({ enabled: true, include: ["amazon", "ebay"] }));
    expect(ours.kept).toBe(32);
    const mix = mixFrom(ours.agg, meta, { blend, upsCharges: ours.upsCharges });
    expect(uspsShareFor(mix, "GV", 0.5)).toBeCloseTo(30 / 32);
    // the surcharge ratio comes from the counted UPS packages' own charges: other 1 ÷ (freight 10 + residential 3 + fuel 2)
    expect(ours.upsCharges?.GV).toMatchObject({ packages: 2, freight: 20, other: 2 });
    expect(mix.upsUplift.GV).toBeCloseTo(1 / 15);
  });

  it("leaves the surcharge buckets to the report when packages carry no charges", () => {
    expect(aggFromPackages([ups({ freight: null, channel: "X" })], null).upsCharges).toBeNull();
  });

  it("counts only a product's shipments from counted channels", () => {
    const s = (o: Partial<ShipmentRecord>): ShipmentRecord => ({ tracking: "T", orderDate: null, shipDate: null, marketplace: null, po: null, so: null, qty: 1, otherItems: [], carrier: "GND", origin: "GV", kind: "USPS", ...o });
    const item = {
      shipments: { GV: 5 },
      shipmentCarriers: { USPS: 2, UPS: 2, "UPS pending": 1 },
      collectShipments: {},
      pendingShipments: { GV: 1 },
      shipmentList: [
        s({ tracking: "9400A", marketplace: "amazon" }),
        s({ tracking: "9400B", marketplace: "ebay" }),
        s({ tracking: "1ZAAA", kind: "UPS" }), // in the cost report as LOWES-SFL
        s({ tracking: "1ZBBB", kind: "UPS", marketplace: "lowes" }),
        s({ tracking: "1ZCCC", kind: "UPS pending", marketplace: "Amazon" }),
        s({ tracking: "FREIGHT", origin: null, kind: null, marketplace: "amazon" }),
      ],
    };
    const byTracking = new Map([["1ZAAA", { channel: "LOWES-SFL", customerFreight: null }]]);
    // shipments not in a cost report yet: the channel the report pairs with their marketplace
    const byMarketplace = new Map([["amazon", "Amazon"], ["ebay", "Ebay"], ["lowes", "LOWES3SOS"]]);
    expect(shipmentChannel(item.shipmentList[2], byTracking, byMarketplace)).toBe("LOWES-SFL");
    expect(shipmentChannel(item.shipmentList[3], byTracking, byMarketplace)).toBe("LOWES3SOS");
    expect(shipmentChannel(item.shipmentList[3], byTracking)).toBeNull();
    const f = adjustInventory(item, includedChannels({ enabled: true, include: ["Amazon", "Ebay"] }), byTracking, byMarketplace);
    expect(f).toMatchObject({ shipments: { GV: 3 }, shipmentCarriers: { USPS: 2, "UPS pending": 1 }, pendingShipments: { GV: 1 }, otherChannels: 2, expedited: 0, listMissing: false });
    // no filter: unchanged
    expect(adjustInventory(item, null, byTracking).shipments).toEqual({ GV: 5 });
    // read before shipments were kept one by one: unchanged, and flagged
    expect(adjustInventory({ ...item, shipmentList: [] }, includedChannels({ enabled: true, include: ["Amazon"] }), byTracking)).toMatchObject({ shipments: { GV: 5 }, listMissing: true });
  });

  it("with \"exclude\", moves shipments whose customer paid to expedite out of the carrier split, not the warehouse split", () => {
    const s = (o: Partial<ShipmentRecord>): ShipmentRecord => ({ tracking: "T", orderDate: null, shipDate: null, marketplace: "amazon", po: null, so: null, qty: 1, otherItems: [], carrier: "GND", origin: "LV", kind: "UPS", ...o });
    const item = {
      shipments: { LV: 4 },
      shipmentCarriers: { UPS: 3, USPS: 1 },
      collectShipments: {},
      pendingShipments: {},
      shipmentList: [s({ tracking: "1ZEXP1" }), s({ tracking: "1ZEXP2" }), s({ tracking: "1ZOURS" }), s({ tracking: "9400X", kind: "USPS" })],
    };
    const byTracking = new Map([
      ["1ZEXP1", { channel: "AMAZON-MERCH", customerFreight: 9.49 }],
      ["1ZEXP2", { channel: "AMAZON-MERCH", customerFreight: 10 }],
      ["1ZOURS", { channel: "AMAZON-MERCH", customerFreight: null }],
    ]);
    const f = adjustInventory(item, null, byTracking, new Map(), "exclude");
    expect(f).toMatchObject({ shipments: { LV: 4 }, shipmentCarriers: { "UPS expedited": 2, UPS: 1, USPS: 1 }, expedited: 2, customerPaid: 19.49, pricedShipments: 3 });
    expect(ownUspsShare(f.shipmentCarriers)).toBeNull(); // only 2 left for the carrier split
    // "net" and "full": they stay in the carrier split; what the customers paid is totalled either way
    for (const m of ["net", "full"] as const) expect(adjustInventory(item, null, byTracking, new Map(), m)).toMatchObject({ shipmentCarriers: { UPS: 3, USPS: 1 }, expedited: 2, customerPaid: 19.49, pricedShipments: 3 });
    // nothing expedited and no filter: unchanged
    expect(adjustInventory(item, null, new Map(), new Map(), "exclude")).toMatchObject({ shipmentCarriers: { UPS: 3, USPS: 1 }, expedited: 0, pricedShipments: 0 });
  });

  it("with \"exclude\", leaves expedited packages out of the warehouse carrier mix only", () => {
    const rows = [...Array.from({ length: 20 }, () => pkg({})), ...Array.from({ length: 20 }, () => ups({ marketplace: "Amazon", customerFreight: 9.49 })), ...Array.from({ length: 5 }, () => ups({ marketplace: "Amazon" }))];
    const meta = { reportId: "r", dateFrom: null, dateTo: null };
    const { agg, expedited, paid } = aggFromPackages(rows, null);
    expect(expedited.GV.ups[0]).toBe(20);
    expect(paid.GV[0]).toBeCloseTo(189.8);
    const blend = (m: "net" | "full" | "exclude") => ({ carrierMethod: "actual-mix" as const, upsSurcharges: false, upsQuotesIncludeFuel: true, expedited: m });
    const without = mixFrom(agg, meta, { blend: blend("full"), expedited: { counts: expedited, paid } });
    const withEx = mixFrom(agg, meta, { blend: blend("exclude"), expedited: { counts: expedited, paid } });
    expect(without.customerPaid).toBeUndefined();
    expect(withEx.customerPaid).toBeUndefined();
    // "net": the carrier mix keeps them, and what customers paid is spread over the band's 45 packages
    const net = mixFrom(agg, meta, { blend: blend("net"), expedited: { counts: expedited, paid } });
    expect(uspsShareFor(net, "GV", 0.5)).toBeCloseTo(20 / 45);
    expect(customerPaidFor(net, "GV", 0.5)).toBeCloseTo(189.8 / 45);
    expect(customerPaidFor(without, "GV", 0.5)).toBe(0);
    expect(uspsShareFor(without, "GV", 0.5)).toBeCloseTo(20 / 45);
    expect(uspsShareFor(withEx, "GV", 0.5)).toBeCloseTo(20 / 25);
    expect(withEx.zoneMix).toEqual(without.zoneMix);
    expect(withEx.resShare).toEqual(without.resShare);
    expect(withEx.originSplit).toEqual(without.originSplit);
  });

  it("is accepted by the settings form", () => {
    const blend = shippingSettingsSchema.shape.blend;
    expect(blend.parse({ carrierMethod: "actual-mix", upsSurcharges: true, upsQuotesIncludeFuel: true, channels: { enabled: true, include: ["Amazon", "Ebay"] } }).channels).toEqual({ enabled: true, include: ["Amazon", "Ebay"] });
    expect(blend.safeParse({ carrierMethod: "actual-mix", upsSurcharges: true, upsQuotesIncludeFuel: true, channels: { enabled: true, include: [""] } }).success).toBe(false);
  });

  it("labels who a package went to without naming a person", () => {
    expect(customerLabel({ destCompany: null, channel: "EBAY" })).toBe("EBAY customer");
    expect(customerLabel({ destCompany: null, channel: "LOWES-SFL" })).toBe("LOWES-SFL customer");
    expect(customerLabel({ destCompany: null, channel: null })).toBe("Customer");
    expect(customerLabel({ destCompany: "ACE HARDWARE 163", channel: "ACE" })).toBe("ACE HARDWARE 163");
    expect(SETTING_DEFAULTS.shippingRates.businessChannels).toEqual([]);
  });

  it("builds the reality check's paid side from the counted packages, expedited ones per the method", () => {
    const row = (o: Partial<{ carrier: string; channel: string | null; customerFreight: number | null; cost: number }>) => ({ carrier: "UPS", service: "GROUND_RES", origin: "LV", zone: 5, billedWeight: 1, cost: 10, channel: "AMAZON-MERCH", customerFreight: null, ...o });
    const rows = [row({}), row({ cost: 12 }), row({ customerFreight: 9.49, cost: 30 }), row({ channel: "PEPBOYS", cost: 20 }), row({ channel: null })];
    const all = historyFromPackages(rows, null, "exclude");
    expect(all.expedited).toBe(1);
    expect(all.history).toEqual([{ carrier: "UPS", service: "GROUND_RES", origin: "LV", zone: 5, weight: 1, count: 4, total: 52 }]);
    const ours = historyFromPackages(rows, includedChannels({ enabled: true, include: ["amazon-merch"] }), "exclude");
    expect(ours).toMatchObject({ expedited: 1, customerPaid: 9.49, history: [{ count: 2, total: 22 }] });
    expect(historyFromPackages(rows, null, "full").history).toMatchObject([{ count: 5, total: 82 }]);
    const net = historyFromPackages(rows, null, "net"); // the default
    expect(net.history[0].count).toBe(5);
    expect(net.history[0].total).toBeCloseTo(82 - 9.49);
    expect(historyFromPackages(rows, null).history[0].total).toBeCloseTo(82 - 9.49);
  });

  it("takes what customers paid to expedite off the blended cost with \"net\" (the default)", () => {
    expect(expeditedMethod(undefined)).toBe("net");
    expect(expeditedMethod({ expedited: "full" })).toBe("full");
    expect(SETTING_DEFAULTS.shippingRates.blend.expedited).toBe("net");
    const meta = { reportId: "r", dateFrom: null, dateTo: null };
    // 40 USPS packages under 1 lb from GV, 10 of them expedited at $6 each: $1.50 per package
    const rows = [...Array.from({ length: 30 }, () => pkg({ zone: 4 })), ...Array.from({ length: 10 }, () => pkg({ zone: 4, customerFreight: 6 }))];
    const { agg, expedited, paid } = aggFromPackages(rows, null);
    const mix = (m: "net" | "full" | "exclude") => mixFrom(agg, meta, { blend: { carrierMethod: "actual-mix", upsSurcharges: false, upsQuotesIncludeFuel: true, expedited: m }, expedited: { counts: expedited, paid } });
    const share: WarehouseShare = { shares: { GV: 1 }, basis: "company", label: "", understates: false };
    const rates = [{ origin: "GV", zone: 4, service: "GROUND_ADVANTAGE", amount: 7 }];
    const w = { ups: 1, usps: 0.5 };
    const net = blendedCost(rates, mix("net"), share, w);
    expect(net).toMatchObject({ gross: 7, cost: 5.5, expedited: { method: "net", credit: 1.5, source: "warehouse" } });
    expect(net.best).toBe(5.5);
    expect(blendedCost(rates, mix("full"), share, w)).toMatchObject({ gross: 7, cost: 7, expedited: { method: "full", credit: 0, source: null } });
    // the product's own shipments in the cost report, when it has 5 or more: 3 of 6 expedited at $8
    expect(blendedCost(rates, mix("net"), share, w, null, { customerPaid: 24, shipments: 6 })).toMatchObject({ cost: 3, expedited: { credit: 4, source: "product", shipments: 6 } });
    expect(expeditedCredit(mix("net"), share, w, { customerPaid: 24, shipments: 4 })).toMatchObject({ credit: 1.5, source: "warehouse" });
    // never below 0
    expect(blendedCost(rates, mix("net"), share, w, null, { customerPaid: 50, shipments: 5 }).cost).toBe(0);
    // the reality check takes the same off the model side
    const history = [{ carrier: "USPS", service: "GROUND_ADVANTAGE", origin: "GV", zone: 4, weight: 0.5, count: 40, total: 40 * 7 - 60 }];
    const chart = [{ service: "GROUND_ADVANTAGE", origin: "GV", zone: 4, weight: 0.5, amount: 7 }];
    const check = realityCheck(history, chart, mix("net"));
    expect(check.bands[0]).toMatchObject({ shipments: 40, actual: 5.5, model: 5.5, diffPct: 0 });
    expect(realityCheck([{ ...history[0], total: 280 }], chart, mix("full")).bands[0]).toMatchObject({ actual: 7, model: 7 });
  });

  it("accepts the expedited method in the settings form", () => {
    const blend = shippingSettingsSchema.shape.blend;
    const base = { carrierMethod: "actual-mix", upsSurcharges: true, upsQuotesIncludeFuel: true };
    for (const m of ["net", "full", "exclude"]) expect(blend.parse({ ...base, expedited: m }).expedited).toBe(m);
    expect(blend.safeParse({ ...base, expedited: "half" }).success).toBe(false);
    expect(blend.parse(base).expedited).toBeUndefined();
  });

  it("works out the expedited credit from the product's channels (Las Vegas under 1 lb: eBay customers pay nothing, Steelman's $1.72)", () => {
    const meta = { reportId: "r", dateFrom: null, dateTo: null };
    const rows = [
      ...Array.from({ length: 40 }, () => pkg({ origin: "LV", channel: "EBAY" })),
      // STEELMAN-WEB: 25 packages, 10 expedited at $4.30 → $1.72 per package
      ...Array.from({ length: 15 }, () => pkg({ origin: "LV", channel: "STEELMAN-WEB" })),
      ...Array.from({ length: 10 }, () => pkg({ origin: "LV", channel: "STEELMAN-WEB", customerFreight: 4.3 })),
      // DICKIES-DS-ECOM: only 10 here, all expedited at $5 (too few in the band: its packages at any warehouse)
      ...Array.from({ length: 10 }, () => pkg({ origin: "LV", channel: "DICKIES-DS-ECOM", customerFreight: 5 })),
      ...Array.from({ length: 30 }, () => pkg({ origin: "LV", channel: "DICKIES-DS-ECOM", billedWeight: 3 })),
    ];
    const { agg, expedited, paid, channels } = aggFromPackages(rows, null);
    expect(channels["steelman-web"].LV.n[0]).toBe(25);
    expect(channels["steelman-web"].LV.paid[0]).toBeCloseTo(43);
    const mix = mixFrom(agg, meta, { blend: { carrierMethod: "actual-mix", upsSurcharges: false, upsQuotesIncludeFuel: true, expedited: "net" }, expedited: { counts: expedited, paid, channels } });
    expect(channelPaidFor(mix, "ebay", "LV", 0.5)).toBe(0);
    expect(channelPaidFor(mix, "STEELMAN-WEB", "LV", 0.5)).toBeCloseTo(1.72);
    // fewer than 20 in the band anywhere: all of the channel's packages
    expect(channelPaidFor(mix, "DICKIES-DS-ECOM", "LV", 0.5)).toBeCloseTo(50 / 40);
    expect(channelPaidFor(mix, "WALMART-EC-MER", "LV", 0.5)).toBeNull();
    // "full": no channel totals kept
    expect(mixFrom(agg, meta, { blend: { carrierMethod: "actual-mix", upsSurcharges: false, upsQuotesIncludeFuel: true, expedited: "full" }, expedited: { counts: expedited, paid, channels } }).channelPaid).toBeUndefined();

    const share: WarehouseShare = { shares: { LV: 1 }, basis: "stock-one", label: "", understates: true };
    const w = { ups: 1, usps: 0.77 };
    // 00040R: 2 eBay, 1 Steelman last month
    const c = expeditedCredit(mix, share, w, { customerPaid: 0, shipments: 2, channels: { EBAY: 2, "STEELMAN-WEB": 1 } });
    expect(c).toMatchObject({ source: "channels", shipments: 3, channels: [{ name: "EBAY", shipments: 2, rate: 0 }, { name: "STEELMAN-WEB", shipments: 1, rate: 1.72 }] });
    expect(c.credit).toBeCloseTo(1.72 / 3, 2);
    expect(expeditedCredit(mix, share, w, { customerPaid: 0, shipments: 1, channels: { EBAY: 1 } }).credit).toBe(0);
    // a channel not in the report: its share at the warehouse's rate
    const warehouse = customerPaidFor(mix, "LV", 0.77);
    expect(expeditedCredit(mix, share, w, { customerPaid: 0, shipments: 0, channels: { "WALMART-EC-MER": 1 } })).toMatchObject({ source: "channels", channels: [{ rate: null }] });
    expect(expeditedCredit(mix, share, w, { customerPaid: 0, shipments: 0, channels: { "WALMART-EC-MER": 1 } }).credit).toBeCloseTo(warehouse, 2);
    // own figure first (5+ in the report), then channels, then the warehouse
    expect(expeditedCredit(mix, share, w, { customerPaid: 10, shipments: 5, channels: { EBAY: 5 } })).toMatchObject({ source: "product", credit: 2 });
    expect(expeditedCredit(mix, share, w, { customerPaid: 0, shipments: 0, channels: {} })).toMatchObject({ source: "warehouse" });
  });

  it("counts a product's shipments per channel, collect and other channels left out", () => {
    const s = (o: Partial<ShipmentRecord>): ShipmentRecord => ({ tracking: "T", orderDate: null, shipDate: null, marketplace: null, po: null, so: null, qty: 1, otherItems: [], carrier: "GA", origin: "LV", kind: "USPS", ...o });
    const item = {
      shipments: { LV: 2 },
      shipmentCarriers: { USPS: 2 },
      collectShipments: {},
      pendingShipments: {},
      shipmentList: [
        s({ tracking: "A" }),
        s({ tracking: "B" }),
        s({ tracking: "C", origin: null, kind: null }), // not placed in a warehouse: still a channel
        s({ tracking: "D", origin: null, kind: null }), // no channel
        s({ tracking: "E", kind: "UPS collect" }),
        s({ tracking: "F" }),
      ],
    };
    const byTracking = new Map([
      ["A", { channel: "EBAY", customerFreight: null }],
      ["B", { channel: "ebay", customerFreight: null }],
      ["C", { channel: "STEELMAN-WEB", customerFreight: null }],
      ["E", { channel: "LOWES-SFL", customerFreight: null }],
      ["F", { channel: "PEPBOYS", customerFreight: null }],
    ]);
    expect(adjustInventory(item, null, byTracking).channels).toEqual({ EBAY: 2, "STEELMAN-WEB": 1, PEPBOYS: 1 });
    expect(adjustInventory(item, includedChannels({ enabled: true, include: ["ebay", "steelman-web"] }), byTracking).channels).toEqual({ EBAY: 2, "STEELMAN-WEB": 1 });
  });
});
