import { describe, expect, it } from "vitest";
import { adjustInventory, counts, customerLabel, includedChannels, packageChannel, shipmentChannel } from "@/lib/shipping/channel-filter";
import { aggFromPackages, mixFrom, ownUspsShare, uspsShareFor, type PackageForMix } from "@/lib/shipping/blended-cost";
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

  it("moves shipments whose customer paid for expedited out of the carrier split, not the warehouse split", () => {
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
    const f = adjustInventory(item, null, byTracking);
    expect(f).toMatchObject({ shipments: { LV: 4 }, shipmentCarriers: { "UPS expedited": 2, UPS: 1, USPS: 1 }, expedited: 2 });
    expect(ownUspsShare(f.shipmentCarriers)).toBeNull(); // only 2 left for the carrier split
    // nothing expedited and no filter: unchanged
    expect(adjustInventory(item, null, new Map())).toMatchObject({ shipmentCarriers: { UPS: 3, USPS: 1 }, expedited: 0 });
  });

  it("leaves expedited packages out of the warehouse carrier mix only", () => {
    const rows = [...Array.from({ length: 20 }, () => pkg({})), ...Array.from({ length: 20 }, () => ups({ marketplace: "Amazon", customerFreight: 9.49 })), ...Array.from({ length: 5 }, () => ups({ marketplace: "Amazon" }))];
    const meta = { reportId: "r", dateFrom: null, dateTo: null };
    const { agg, expedited } = aggFromPackages(rows, null);
    expect(expedited.GV.ups[0]).toBe(20);
    const without = mixFrom(agg, meta, {});
    const withEx = mixFrom(agg, meta, { carrierMixExclude: expedited });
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

  it("builds the reality check's paid side from the counted packages, without expedited ones", () => {
    const row = (o: Partial<{ carrier: string; channel: string | null; customerFreight: number | null; cost: number }>) => ({ carrier: "UPS", service: "GROUND_RES", origin: "LV", zone: 5, billedWeight: 1, cost: 10, channel: "AMAZON-MERCH", customerFreight: null, ...o });
    const rows = [row({}), row({ cost: 12 }), row({ customerFreight: 9.49, cost: 30 }), row({ channel: "PEPBOYS", cost: 20 }), row({ channel: null })];
    const all = historyFromPackages(rows, null);
    expect(all.expedited).toBe(1);
    expect(all.history).toEqual([{ carrier: "UPS", service: "GROUND_RES", origin: "LV", zone: 5, weight: 1, count: 4, total: 52 }]);
    const ours = historyFromPackages(rows, includedChannels({ enabled: true, include: ["amazon-merch"] }));
    expect(ours).toMatchObject({ expedited: 1, history: [{ count: 2, total: 22 }] });
  });
});
