import { USPS_NONSTANDARD_DEFAULTS, uspsNonstandardFee } from "@/lib/shipping/dims";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { bandIndex, customerPaidFor, loadMix, uspsShareFor, WEIGHT_BANDS, MIN_BAND_MIX_SHIPMENTS, type MixData } from "@/lib/shipping/blended-cost";
import { pendingAsOurs } from "@/lib/shipping/carrier-labels";
import { counts as countsChannel, expeditedMethod, includedChannels, packageChannel } from "@/lib/shipping/channel-filter";
import type { ExpeditedMethod } from "@/lib/settings";
import { toItem } from "@/lib/shipping/mango-inventory";
import { marketplaceChannels } from "@/lib/shipping/blended-view";
import { withReportShipments } from "@/lib/shipping/product-shipments";
import type { ShipmentRecord } from "@/lib/shipping/mango-inventory-parse";
import type { UpsChargeTotals } from "@/lib/shipping/report";

// The shipments behind a product's blended cost, for the drill-down in its detail dialog:
//  1. the product's own shipments: every box of the cost report's orders with the product, plus the inventory page's
//     newer and collect ones (or, for a report without order items, the inventory page's last month), with what each
//     cost from the cost report;
//  2. for each warehouse it ships from, the cost report's packages in the product's weight band: the ones behind that
//     warehouse's carrier mix and UPS surcharge ratio, which the blended cost uses when the product has too few
//     shipments of its own.

export const blendShipmentsQuery = z.object({
  part: z.string().trim().min(1).max(100),
  ups: z.coerce.number().positive().max(1000).optional(),
  usps: z.coerce.number().positive().max(1000).optional(),
  // the product's box: Mango's USPS costs don't include the USPS nonstandard fee, so it's added from this
  length: z.coerce.number().positive().max(1000).optional(),
  width: z.coerce.number().positive().max(1000).optional(),
  height: z.coerce.number().positive().max(1000).optional(),
  origins: z
    .string()
    .max(200)
    .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean)),
});
export type BlendShipmentsQuery = z.infer<typeof blendShipmentsQuery>;

const TABLE_ROWS = 200;
const r2 = (x: number) => Math.round(x * 100) / 100;

export type ProductShipment = ShipmentRecord & {
  /** How it counted toward the blended cost ("other-channel": left out by the channel filter; "not-in-report": too new for the cost report, channel unknown). */
  counted: "ours" | "collect" | "pending" | "not-placed" | "other-channel" | "not-in-report";
  /** Its channel: the cost report's (UPS reference 5, else marketplace) for its tracking number, else Mango's marketplace. */
  channel: string | null;
  /** From the newest cost report with this tracking number (prepaid packages only), plus `uspsFee` for USPS. */
  paid: number | null;
  /** The USPS nonstandard fee added to a USPS shipment's cost: Mango's label cost doesn't include it. */
  uspsFee: number | null;
  zone: number | null;
  billedWeight: number | null;
  actualWeight: number | null;
  service: string | null;
  /** What the customer paid for expedited shipping (how it counts depends on the expedited method). */
  customerFreight: number | null;
};

export type BandPackage = { tracking: string; shippedAt: string | null; carrier: string; service: string; zone: number; actualWeight: number | null; billedWeight: number; cost: number; po: string | null; channel: string | null; customerFreight: number | null };
export type ChannelRow = { channel: string; usps: number; ups: number; uspsPaid: number | null; upsPaid: number | null; counted: boolean; /** What its customers paid to expedite per package at this weight. */ customerPaid: number | null };

export type WarehouseBand = {
  origin: string;
  name: string;
  /** The carrier mix's band (from the USPS billable weight) and what it gives. */
  band: string;
  usps: number;
  ups: number;
  /** The USPS share the blended cost uses for this warehouse at this weight, and where it came from. */
  uspsShare: number | null;
  shareFrom: "warehouse" | "company" | "none";
  uspsPaid: number | null;
  upsPaid: number | null;
  byChannel: ChannelRow[];
  packages: BandPackage[];
  /** The UPS surcharge ratio's band (from the UPS billable weight), its charges and ratio. */
  surchargeBand: string;
  charges: UpsChargeTotals | null;
  ratio: number;
  /** With the "net" method: what customers paid to expedite per package at this weight, taken off the cost. */
  customerPaid: number;
};

export type BlendShipments = {
  report: { from: string | null; to: string | null } | null;
  /** Packages are kept only for cost reports imported since the Carrier choice report was added. */
  packagesKept: boolean;
  /** `period`: the cost report's period when the shipments come from its orders (null: the inventory page's last month). */
  product: { readAt: string | null; listKept: boolean; shipments: ProductShipment[]; pendingRate: number | null; period: string | null };
  warehouses: WarehouseBand[];
  /** The channel filter, when applied: the channels counted. */
  channels: string[] | null;
  /** How packages the customer paid to expedite count (Settings). */
  expedited: ExpeditedMethod;
};

const channelOf = (p: { channel: string | null }) => p.channel || "(none)";
const avg = (xs: number[]) => (xs.length ? r2(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

/** A band's billed-weight range as a Prisma filter (the first band holds everything up to 1 lb; the last, everything above 50). */
function bandFilter(i: number) {
  const b = WEIGHT_BANDS[i];
  if (i === 0) return { lte: b.max };
  if (i === WEIGHT_BANDS.length - 1) return { gt: b.min };
  return { gt: b.min, lte: b.max };
}

function shareFrom(mix: Pick<MixData, "carrierMix">, origin: string, lb: number): WarehouseBand["shareFrom"] {
  const i = bandIndex(lb), own = mix.carrierMix[origin];
  if (own && own.ups[i] + own.usps[i] >= MIN_BAND_MIX_SHIPMENTS) return "warehouse";
  return uspsShareFor(mix, origin, lb) == null ? "none" : "company";
}

export async function loadBlendShipments(q: BlendShipmentsQuery): Promise<BlendShipments> {
  const [mix, inv, s] = await Promise.all([loadMix(), prisma.productInventory.findUnique({ where: { partNumber: q.part } }), getSetting("shippingRates")]);
  const name = (c: string) => s.origins.find((o) => o.code === c)?.name ?? c;

  // 1. the product's own shipments, with what each cost
  const read = inv ? toItem(inv) : null;
  const merged = await withReportShipments(read ? [read] : [], [q.part]);
  const item = merged.items[0] ?? read;
  const list = item?.shipmentList ?? [];
  const period = item?.fromReport ? (merged.period ?? null) : null;
  const known = list.length
    ? await prisma.shippingPackage.findMany({
        where: { tracking: { in: list.map((x) => x.tracking.toUpperCase()) } },
        select: { tracking: true, carrier: true, cost: true, zone: true, billedWeight: true, actualWeight: true, service: true, channel: true, marketplace: true, customerFreight: true, report: { select: { createdAt: true } } },
      })
    : [];
  const newest = new Map<string, (typeof known)[number]>();
  for (const k of known) {
    const t = k.tracking.toUpperCase(), had = newest.get(t);
    if (!had || had.report.createdAt < k.report.createdAt) newest.set(t, k);
  }
  const set = mix?.filter?.applied ? includedChannels(s.blend.channels) : null;
  const box = q.length && q.width && q.height ? { length: q.length, width: q.width, height: q.height } : null;
  const fee = uspsNonstandardFee(box, { ...USPS_NONSTANDARD_DEFAULTS, ...s.blend.uspsNonstandard }).total;
  const byMarketplace = await marketplaceChannels();
  const shipments: ProductShipment[] = list.map((x) => {
    const k = newest.get(x.tracking.toUpperCase());
    const channel = (k ? packageChannel(k) : null) ?? (x.marketplace ? byMarketplace.get(x.marketplace.toLowerCase()) : undefined) ?? null;
    const counted: ProductShipment["counted"] = !x.kind
      ? "not-placed"
      : x.kind === "UPS collect"
        ? "collect"
        : !countsChannel(set, channel)
          ? !k && !channel ? "not-in-report" : "other-channel"
          : x.kind === "UPS pending"
            ? "pending"
            : "ours";
    // only when the order holds just this product: with other items, which box went in this package isn't known
    const addFee = k?.carrier === "USPS" && fee > 0 && !x.otherItems?.length ? fee : null;
    return { ...x, channel, counted, paid: k ? r2(k.cost + (addFee ?? 0)) : null, uspsFee: addFee, zone: k?.zone ?? null, billedWeight: k?.billedWeight ?? null, actualWeight: k?.actualWeight ?? null, service: k?.service ?? null, customerFreight: (k?.customerFreight ?? 0) > 0 ? k!.customerFreight : null };
  });

  // 2. each warehouse's packages in the product's weight band
  const carrierLb = q.usps ?? q.ups ?? null, upsLb = q.ups ?? q.usps ?? null;
  const warehouses: WarehouseBand[] = [];
  let packagesKept = false;
  if (mix && carrierLb != null) {
    const i = bandIndex(carrierLb), j = bandIndex(upsLb ?? carrierLb);
    packagesKept = (await prisma.shippingPackage.count({ where: { reportId: mix.reportId } })) > 0;
    for (const origin of q.origins) {
      const all = packagesKept
        ? await prisma.shippingPackage.findMany({
            where: { reportId: mix.reportId, origin, billedWeight: bandFilter(i), ...(mix.blend.warranty === false ? { warranty: false } : {}) },
            orderBy: [{ shippedAt: "desc" }, { tracking: "asc" }],
            select: { tracking: true, shippedAt: true, carrier: true, service: true, zone: true, actualWeight: true, billedWeight: true, cost: true, po: true, channel: true, marketplace: true, customerFreight: true },
          })
        : [];
      const channels = new Map<string, { usps: number[]; ups: number[]; counted: boolean; paid: number }>();
      for (const r of all) {
        const c = channels.get(channelOf(r)) ?? { usps: [], ups: [], counted: countsChannel(set, packageChannel(r)), paid: 0 };
        (r.carrier === "USPS" ? c.usps : c.ups).push(r.cost);
        c.paid += Math.max(0, r.customerFreight ?? 0);
        channels.set(channelOf(r), c);
      }
      // with the channel filter on, only the counted channels' packages (the ones the carrier mix and surcharges use)
      const rows = all.filter((r) => countsChannel(set, packageChannel(r)));
      const usps = rows.filter((r) => r.carrier === "USPS"), ups = rows.filter((r) => r.carrier !== "USPS");
      const bands = mix.upsCharges?.[origin]?.bands;
      warehouses.push({
        origin,
        name: name(origin),
        band: WEIGHT_BANDS[i].label,
        // the mix's own counts (the same packages, from the report's totals): exact even when package rows are missing
        usps: mix.carrierMix[origin]?.usps[i] ?? usps.length,
        ups: mix.carrierMix[origin]?.ups[i] ?? ups.length,
        uspsShare: uspsShareFor(mix, origin, carrierLb),
        shareFrom: shareFrom(mix, origin, carrierLb),
        uspsPaid: avg(usps.map((r) => r.cost)),
        upsPaid: avg(ups.map((r) => r.cost)),
        byChannel: [...channels.entries()]
          .map(([channel, c]) => ({ channel, usps: c.usps.length, ups: c.ups.length, uspsPaid: avg(c.usps), upsPaid: avg(c.ups), counted: c.counted, customerPaid: c.usps.length + c.ups.length ? r2(c.paid / (c.usps.length + c.ups.length)) : null }))
          .sort((a, b) => Number(b.counted) - Number(a.counted) || b.usps + b.ups - (a.usps + a.ups)),
        packages: rows.slice(0, TABLE_ROWS).map((r) => ({ tracking: r.tracking, shippedAt: r.shippedAt?.toISOString() ?? null, carrier: r.carrier, service: r.service, zone: r.zone, actualWeight: r.actualWeight, billedWeight: r.billedWeight, cost: r2(r.cost), po: r.po, channel: r.channel, customerFreight: (r.customerFreight ?? 0) > 0 ? r.customerFreight : null })),
        surchargeBand: WEIGHT_BANDS[j].label,
        charges: bands?.[j] ?? null,
        ratio: mix.upsUpliftByBand[origin]?.[j] ?? mix.upsUplift[origin] ?? 0,
        customerPaid: Math.round(customerPaidFor(mix, origin, carrierLb) * 100) / 100,
      });
    }
  }

  return {
    report: mix ? { from: mix.dateFrom, to: mix.dateTo } : null,
    packagesKept,
    product: { readAt: read?.fetchedAt ?? null, listKept: list.length > 0 || !item?.fetchedAt || Object.keys(item.shipments).length === 0, shipments, pendingRate: pendingAsOurs(item?.shipmentCarriers).rate, period },
    warehouses,
    channels: set ? (s.blend.channels?.include ?? []) : null,
    expedited: expeditedMethod(mix?.blend ?? s.blend),
  };
}
