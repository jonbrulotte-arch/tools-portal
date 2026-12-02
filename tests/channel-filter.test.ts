import { describe, expect, it } from "vitest";
import { channelFilteredInventory, counts, includedChannels, packageChannel, shipmentChannel } from "@/lib/shipping/channel-filter";
import { aggFromPackages, mixFrom, uspsShareFor, type PackageForMix } from "@/lib/shipping/blended-cost";
import { shippingSettingsSchema } from "@/lib/shipping/settings-schema";
import { SETTING_DEFAULTS } from "@/lib/settings";
import type { ShipmentRecord } from "@/lib/shipping/mango-inventory-parse";

const pkg = (o: Partial<PackageForMix>): PackageForMix => ({ origin: "GV", zone: 4, carrier: "USPS", service: "GROUND_ADVANTAGE", billedWeight: 0.5, channel: null, marketplace: "Amazon", freight: null, fuel: null, residential: null, weightHandling: null, other: null, ...o });
const ups = (o: Partial<PackageForMix>) => pkg({ carrier: "UPS", service: "GROUND_RES", billedWeight: 1, marketplace: null, freight: 10, fuel: 2, residential: 3, weightHandling: 0, other: 1, ...o });

describe("channel filter", () => {
  it("is off unless enabled with something ticked", () => {
    expect(SETTING_DEFAULTS.shippingRates.blend.channels).toEqual({ enabled: false, include: [] });
    expect(includedChannels(undefined)).toBeNull();
    expect(includedChannels({ enabled: false, include: ["Amazon"] })).toBeNull();
    expect(includedChannels({ enabled: true, include: [] })).toBeNull();
    expect([...includedChannels({ enabled: true, include: [" Amazon ", "walmart-MP"] })!]).toEqual(["amazon", "walmart-mp"]);
  });

  it("matches a package by UPS reference 5, else marketplace, ignoring capitals; no channel never counts", () => {
    const set = includedChannels({ enabled: true, include: ["Amazon", "Ebay"] });
    expect(packageChannel({ channel: "LOWES-SFL", marketplace: "Amazon" })).toBe("LOWES-SFL");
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
    const byTracking = new Map([["1ZAAA", "LOWES-SFL"]]);
    expect(shipmentChannel(item.shipmentList[2], byTracking)).toBe("LOWES-SFL");
    const f = channelFilteredInventory(item, includedChannels({ enabled: true, include: ["Amazon", "Ebay"] }), byTracking);
    expect(f).toMatchObject({ shipments: { GV: 3 }, shipmentCarriers: { USPS: 2, "UPS pending": 1 }, pendingShipments: { GV: 1 }, otherChannels: 2, listMissing: false });
    // no filter: unchanged
    expect(channelFilteredInventory(item, null, byTracking).shipments).toEqual({ GV: 5 });
    // read before shipments were kept one by one: unchanged, and flagged
    expect(channelFilteredInventory({ ...item, shipmentList: [] }, includedChannels({ enabled: true, include: ["Amazon"] }), byTracking)).toMatchObject({ shipments: { GV: 5 }, listMissing: true });
  });

  it("is accepted by the settings form", () => {
    const blend = shippingSettingsSchema.shape.blend;
    expect(blend.parse({ carrierMethod: "actual-mix", upsSurcharges: true, upsQuotesIncludeFuel: true, channels: { enabled: true, include: ["Amazon", "Ebay"] } }).channels).toEqual({ enabled: true, include: ["Amazon", "Ebay"] });
    expect(blend.safeParse({ carrierMethod: "actual-mix", upsSurcharges: true, upsQuotesIncludeFuel: true, channels: { enabled: true, include: [""] } }).success).toBe(false);
  });
});
