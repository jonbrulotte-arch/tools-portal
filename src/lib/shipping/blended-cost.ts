import { pendingAsOurs } from "@/lib/shipping/carrier-labels";
import { counts as countsChannel, expeditedMethod, includedChannels, normChannel, packageChannel } from "@/lib/shipping/channel-filter";
export { pendingAsOurs };
import { prisma } from "@/lib/prisma";
import { getSetting, type BlendSettings, type ExpeditedMethod } from "@/lib/settings";
import { ZONES, upsTier, uspsTier } from "@/lib/shipping/weights";
import type { ItemInventory } from "@/lib/shipping/mango-inventory";
import type { ReportSummary, UpsChargeTotals, UpsCharges } from "@/lib/shipping/report";

// Blended shipping cost: one expected cost per unit for a product that may ship from either warehouse.
//   cost = Σ warehouse share × Σ zone share (that warehouse's own zone mix) × cell cost
//   UPS price = quote × (1 + the warehouse's UPS surcharge ratio), when surcharges are on (Settings)
//   UPS = residential share × UPS residential + (1 − residential share) × UPS commercial
//   cell cost, "actual carrier mix": USPS share × USPS + (1 − USPS share) × UPS, the USPS share being what that
//     warehouse really shipped USPS at that weight band in the cost report
//   cell cost, "cheapest carrier": residential share × min(USPS, UPS res) + (1 − residential share) × min(USPS, UPS com)
// SIMPLE VERSION: a warehouse's zone mix is its historical mix, even for a product only one warehouse stocks
// (that warehouse then also covers customers the other one normally serves, so this understates their cost).
// The reality check below shows whether that matters.

export const MIN_OWN_SHIPMENTS = 5;
/** A warehouse's own residential share needs this many UPS packages; otherwise the company's is used. */
export const MIN_ORIGIN_SHIPMENTS_FOR_RES_SHARE = 50;
/** A warehouse's own carrier split for a weight band needs this many shipments; otherwise the company's is used. */
export const MIN_BAND_MIX_SHIPMENTS = 20;
/** UPS surcharge ratios are capped here, so a report with odd adjustments can't run away with the cost. */
export const MAX_UPS_UPLIFT = 0.6;
/**
 * Weight bands starting at or above this get no UPS surcharge. Quotes there already carry additional handling (by
 * the billed weight, so even for boxes UPS bills by size that weigh less), which covers the few large-package and
 * address-correction charges; the 50–150 lb band matched what we paid without surcharges and overshot with them.
 */
export const NO_UPS_SURCHARGE_FROM_LB = 50;
const COVERAGE_OK = 0.8;

export type CarrierMethod = BlendSettings["carrierMethod"];
export const DEFAULT_BLEND: BlendSettings = { carrierMethod: "actual-mix", upsSurcharges: true, upsQuotesIncludeFuel: true };

export type MixData = {
  reportId: string;
  dateFrom: string | null;
  dateTo: string | null;
  /** How carriers are chosen and whether UPS surcharges are added (Settings → Blended cost method). */
  blend: BlendSettings;
  /** Shipments per warehouse and weight band (index into WEIGHT_BANDS), per carrier. */
  carrierMix: Record<string, { ups: number[]; usps: number[] }>;
  /** Each warehouse's UPS charges in the cost report (null for reports processed before charges were kept). */
  upsCharges: Record<string, UpsCharges> | null;
  /** The ratio added to each warehouse's UPS quotes overall (0 when surcharges are off or unknown). */
  upsUplift: Record<string, number>;
  /** The same per weight band, falling back to the overall ratio where a band has too few UPS packages. */
  upsUpliftByBand: Record<string, number[]>;
  /** Share of each warehouse's prepaid shipments per zone (sums to 1 per warehouse). */
  zoneMix: Record<string, Record<number, number>>;
  /** Share of UPS shipments to residential addresses, per warehouse. */
  resShare: Record<string, number>;
  /** Share of all shipments per warehouse. */
  originSplit: Record<string, number>;
  shipments: number;
  /** The package counts behind originSplit, zoneMix and resShare (zones 2–8), for showing the working. */
  originCounts?: Record<string, number>;
  zoneCounts?: Record<string, Record<number, number>>;
  resCounts?: Record<string, { res: number; com: number }>;
  /** The channel filter (Settings), when on: whether it could be applied, and how many packages it kept. */
  filter?: MixFilter;
  /**
   * With the expedited method "net": what customers paid to expedite, summed per warehouse and weight band (the
   * carrier mix's bands and packages), to be spread over all of the band's packages.
   */
  customerPaid?: Record<string, number[]>;
  /** The same per channel (lower case): packages and what customers paid, per warehouse and weight band ("net" only). */
  channelPaid?: ChannelPaid;
};
/** Channel (lower case) → warehouse → packages (`n`) and what customers paid to expedite (`paid`), per weight band. */
export type ChannelPaid = Record<string, Record<string, { n: number[]; paid: number[] }>>;

/** Pure: adds packages (and what their customers paid) to the per-channel totals. */
export function addChannelPaid(c: ChannelPaid, channel: string | null, origin: string, billedWeight: number, paid: number, n = 1) {
  if (!channel) return;
  const m = ((c[normChannel(channel)] ??= {})[origin] ??= { n: WEIGHT_BANDS.map(() => 0), paid: WEIGHT_BANDS.map(() => 0) });
  const i = bandIndex(billedWeight);
  m.n[i] += n;
  m.paid[i] += paid;
}
export type MixFilter = {
  include: string[];
  applied: boolean;
  /** Why it isn't applied: the report has no package rows (processed before they were kept), or no package is in a ticked channel. */
  reason?: "no-packages" | "no-match" | "reimport";
  kept: number;
  total: number;
  /** False when the report has no per-package charges yet: the UPS surcharge ratios then use every package. */
  chargesFiltered: boolean;
};

type AggRow = { origin: string; zone: number; carrier: string; service: string; count: number; weight?: number };
/** Packages per warehouse, carrier and weight band (index into WEIGHT_BANDS). */
export type BandCounts = Record<string, { ups: number[]; usps: number[] }>;

/** Pure: adds a package to per-warehouse/carrier/band counts. */
export function addBandCount(c: BandCounts, origin: string, carrier: string, billedWeight: number, n = 1) {
  const m = (c[origin] ??= { ups: WEIGHT_BANDS.map(() => 0), usps: WEIGHT_BANDS.map(() => 0) });
  m[carrier === "USPS" ? "usps" : "ups"][bandIndex(billedWeight)] += n;
}

/** The WEIGHT_BANDS index a billed weight falls in (the first band includes everything up to 1 lb). */
export function bandIndex(lb: number): number {
  const i = WEIGHT_BANDS.findIndex((b) => lb <= b.max);
  return i < 0 ? WEIGHT_BANDS.length - 1 : i;
}

/**
 * The share of UPS quotes to add for surcharges the quote doesn't include, from a warehouse's UPS charges:
 * everything except freight, residential (quoted for home addresses), handling by weight (over 50 lb, quoted by
 * weight) and, when the quotes include it, fuel, divided by what the quotes do cover.
 */
export function upsUpliftFrom(c: UpsChargeTotals | undefined, includesFuel: boolean): number {
  if (!c) return 0;
  const covered = c.freight + c.residential + (c.weightHandling ?? 0) + (includesFuel ? c.fuel : 0);
  const extra = c.other + (includesFuel ? 0 : c.fuel);
  if (covered <= 0) return 0;
  return Math.min(MAX_UPS_UPLIFT, Math.max(0, extra / covered));
}

/** Pure: mixes from the cost report's per-origin/zone/service(/weight) counts. */
export function mixFrom(
  rows: AggRow[],
  meta: { reportId: string; dateFrom: string | null; dateTo: string | null },
  opts: { blend?: BlendSettings; upsCharges?: Record<string, UpsCharges> | null; expedited?: { counts: BandCounts; paid: Record<string, number[]>; channels?: ChannelPaid } | null } = {},
): MixData {
  const blend = opts.blend ?? { carrierMethod: "cheapest", upsSurcharges: false, upsQuotesIncludeFuel: true };
  const upsCharges = opts.upsCharges ?? null;
  const byOriginZone: Record<string, Record<number, number>> = {};
  const byOrigin: Record<string, number> = {};
  const res: Record<string, { res: number; com: number }> = {};
  const carrierMix: MixData["carrierMix"] = {};
  let total = 0;
  for (const r of rows) {
    if (!ZONES.includes(r.zone)) continue;
    (byOriginZone[r.origin] ??= {})[r.zone] = (byOriginZone[r.origin][r.zone] ?? 0) + r.count;
    byOrigin[r.origin] = (byOrigin[r.origin] ?? 0) + r.count;
    total += r.count;
    if (r.weight != null) {
      const m = (carrierMix[r.origin] ??= { ups: WEIGHT_BANDS.map(() => 0), usps: WEIGHT_BANDS.map(() => 0) });
      m[r.carrier === "USPS" ? "usps" : "ups"][bandIndex(r.weight)] += r.count;
    }
    if (r.carrier === "UPS") {
      const x = (res[r.origin] ??= { res: 0, com: 0 });
      if (r.service === "GROUND_RES") x.res += r.count;
      else x.com += r.count;
    }
  }
  // what customers paid to expedite, for "net" (over every package in the band, before any is left out)
  const method = expeditedMethod(blend);
  const customerPaid = method === "net" && opts.expedited ? opts.expedited.paid : undefined;
  // "exclude": packages whose customer paid to expedite are left out of the carrier habit
  for (const [origin, ex] of Object.entries(method === "exclude" ? (opts.expedited?.counts ?? {}) : {})) {
    const m = carrierMix[origin];
    if (!m) continue;
    for (let i = 0; i < WEIGHT_BANDS.length; i++) {
      m.ups[i] = Math.max(0, m.ups[i] - (ex.ups[i] ?? 0));
      m.usps[i] = Math.max(0, m.usps[i] - (ex.usps[i] ?? 0));
    }
  }
  const all = Object.values(res).reduce((a, x) => ({ res: a.res + x.res, com: a.com + x.com }), { res: 0, com: 0 });
  const overallRes = all.res + all.com ? all.res / (all.res + all.com) : 0.5;
  return {
    ...meta,
    blend,
    carrierMix,
    upsCharges,
    upsUplift: Object.fromEntries(Object.keys(byOrigin).map((o) => [o, blend.upsSurcharges ? upsUpliftFrom(upsCharges?.[o], blend.upsQuotesIncludeFuel) : 0])),
    upsUpliftByBand: Object.fromEntries(
      Object.keys(byOrigin).map((o) => {
        const c = upsCharges?.[o];
        const all = blend.upsSurcharges ? upsUpliftFrom(c, blend.upsQuotesIncludeFuel) : 0;
        return [o, WEIGHT_BANDS.map((b, i) => (b.min >= NO_UPS_SURCHARGE_FROM_LB ? 0 : blend.upsSurcharges && c?.bands?.[i] && c.bands[i].packages >= MIN_BAND_MIX_SHIPMENTS ? upsUpliftFrom(c.bands[i], blend.upsQuotesIncludeFuel) : all))];
      }),
    ),
    zoneMix:Object.fromEntries(Object.entries(byOriginZone).map(([o, z]) => [o, Object.fromEntries(Object.entries(z).map(([zone, n]) => [Number(zone), n / byOrigin[o]]))])),
    resShare: Object.fromEntries(Object.keys(byOrigin).map((o) => {
      const x = res[o];
      return [o, x && x.res + x.com >= MIN_ORIGIN_SHIPMENTS_FOR_RES_SHARE ? x.res / (x.res + x.com) : overallRes];
    })),
    originSplit: Object.fromEntries(Object.entries(byOrigin).map(([o, n]) => [o, n / total])),
    shipments: total,
    originCounts: byOrigin,
    zoneCounts: byOriginZone,
    resCounts: res,
    ...(customerPaid ? { customerPaid, ...(opts.expedited?.channels ? { channelPaid: opts.expedited.channels } : {}) } : {}),
  };
}

/**
 * With the expedited method "net": what customers paid to expedite per package at this billed weight from a warehouse
 * (spread over every package in its weight band; the company's band when the warehouse has too few packages there).
 * 0 for the other methods, or when nothing was paid.
 */
export function customerPaidFor(mix: Pick<MixData, "carrierMix" | "customerPaid">, origin: string, lb: number): number {
  if (!mix.customerPaid) return 0;
  const i = bandIndex(lb);
  const n = (o: string) => (mix.carrierMix[o]?.ups[i] ?? 0) + (mix.carrierMix[o]?.usps[i] ?? 0);
  if (n(origin) >= MIN_BAND_MIX_SHIPMENTS) return (mix.customerPaid[origin]?.[i] ?? 0) / n(origin);
  let paid = 0, all = 0;
  for (const o of Object.keys(mix.carrierMix)) {
    paid += mix.customerPaid[o]?.[i] ?? 0;
    all += n(o);
  }
  return all ? paid / all : 0;
}

/**
 * With "net": what one channel's customers paid to expedite per package, for a warehouse and billed weight: that
 * channel's packages there when it has 20 or more, else its packages in the band at any warehouse (20 or more), else
 * all of its packages. Null when the channel isn't in the cost report (or the method isn't "net").
 */
export function channelPaidFor(mix: Pick<MixData, "channelPaid">, channel: string, origin: string, lb: number): number | null {
  const d = channelPaidDetail(mix, channel, origin, lb);
  return d ? d.paid / d.n : null;
}

/** The packages behind `channelPaidFor`: which level was used ("warehouse", "band" at any warehouse, or "all" of the channel's), and their count and paid. */
export function channelPaidDetail(mix: Pick<MixData, "channelPaid">, channel: string, origin: string, lb: number): { level: "warehouse" | "band" | "all"; n: number; paid: number } | null {
  const c = mix.channelPaid?.[normChannel(channel)];
  if (!c) return null;
  const i = bandIndex(lb);
  const here = c[origin];
  if (here && here.n[i] >= MIN_BAND_MIX_SHIPMENTS) return { level: "warehouse", n: here.n[i], paid: here.paid[i] };
  let n = 0, paid = 0, nAll = 0, paidAll = 0;
  for (const m of Object.values(c)) {
    n += m.n[i];
    paid += m.paid[i];
    nAll += m.n.reduce((a, x) => a + x, 0);
    paidAll += m.paid.reduce((a, x) => a + x, 0);
  }
  if (n >= MIN_BAND_MIX_SHIPMENTS) return { level: "band", n, paid };
  return nAll ? { level: "all", n: nAll, paid: paidAll } : null;
}

export type PackageForMix = {
  origin: string;
  zone: number;
  carrier: string;
  service: string;
  billedWeight: number;
  channel: string | null;
  marketplace: string | null;
  freight: number | null;
  fuel: number | null;
  residential: number | null;
  weightHandling: number | null;
  other: number | null;
  customerFreight: number | null;
  /** A warranty replacement (WARRORD order); left out when Settings says not to count them. */
  warranty?: boolean;
};

/**
 * Pure: the cost report's totals rebuilt from its package rows, keeping only the packages whose channel counts: the
 * per-origin/zone/service/weight counts `mixFrom` takes, and each warehouse's UPS charges overall and per weight band
 * (null when the rows carry no charges, i.e. the report was processed before they were kept).
 */
export function aggFromPackages(
  rows: PackageForMix[],
  set: Set<string> | null,
  skipWarranty = false,
): { agg: AggRow[]; upsCharges: Record<string, UpsCharges> | null; kept: number; expedited: BandCounts; paid: Record<string, number[]>; channels: ChannelPaid } {
  const expedited: BandCounts = {};
  const paid: Record<string, number[]> = {};
  const channels: ChannelPaid = {};
  const agg = new Map<string, AggRow>();
  const charges: Record<string, UpsCharges> = {};
  let kept = 0, withCharges = 0;
  const noCharges = (): UpsChargeTotals => ({ packages: 0, freight: 0, fuel: 0, residential: 0, weightHandling: 0, other: 0 });
  for (const p of rows) {
    if (!countsChannel(set, packageChannel(p))) continue;
    if (skipWarranty && p.warranty) continue;
    kept++;
    addChannelPaid(channels, packageChannel(p), p.origin, p.billedWeight, Math.max(0, p.customerFreight ?? 0));
    if ((p.customerFreight ?? 0) > 0) {
      addBandCount(expedited, p.origin, p.carrier, p.billedWeight);
      (paid[p.origin] ??= WEIGHT_BANDS.map(() => 0))[bandIndex(p.billedWeight)] += p.customerFreight!;
    }
    const k = [p.origin, p.zone, p.carrier, p.service, p.billedWeight].join("|");
    const a = agg.get(k) ?? { origin: p.origin, zone: p.zone, carrier: p.carrier, service: p.service, weight: p.billedWeight, count: 0 };
    a.count++;
    agg.set(k, a);
    if (p.carrier === "UPS" && p.freight != null) {
      withCharges++;
      const c = (charges[p.origin] ??= { ...noCharges(), bands: WEIGHT_BANDS.map(noCharges) });
      for (const t of [c, c.bands![bandIndex(p.billedWeight)]]) {
        t.packages++;
        t.freight += p.freight;
        t.fuel += p.fuel ?? 0;
        t.residential += p.residential ?? 0;
        t.weightHandling += p.weightHandling ?? 0;
        t.other += p.other ?? 0;
      }
    }
  }
  return { agg: [...agg.values()], upsCharges: withCharges ? charges : null, kept, expedited, paid, channels };
}

const MIX_CACHE_MS = 10 * 60_000;
const mixCache = new Map<string, { at: number; mix: MixData | null }>();
/** Drops the cached mix (a new cost report just became the newest READY one). */
export function clearMixCache() {
  mixCache.clear();
}

/**
 * Mixes from the newest processed cost report, or null if there isn't one. With the channel filter on (Settings), from
 * the report's packages in the ticked channels only; if the report has no package rows yet, from all of it (and
 * `filter.applied` says so).
 */
export async function loadMix(): Promise<MixData | null> {
  const [report, s] = await Promise.all([
    prisma.shippingReport.findFirst({ where: { status: "READY" }, orderBy: { createdAt: "desc" }, select: { id: true, dateFrom: true, dateTo: true, summary: true } }),
    getSetting("shippingRates"),
  ]);
  if (!report) return null;
  const meta = { reportId: report.id, dateFrom: report.dateFrom?.toISOString() ?? null, dateTo: report.dateTo?.toISOString() ?? null };
  const reportCharges = (report.summary as ReportSummary | null)?.upsCharges ?? null;
  const set = includedChannels(s.blend.channels);
  // warranty replacements left out (Settings): only the package rows say which boxes they are
  const skipWarranty = s.blend.warranty === false;
  if (set || skipWarranty) {
    const key = `${report.id}|${JSON.stringify(s.blend)}`;
    const hit = mixCache.get(key);
    if (hit && Date.now() - hit.at < MIX_CACHE_MS) return hit.mix;
    const rows = await prisma.shippingPackage.findMany({
      where: { reportId: report.id },
      select: { origin: true, zone: true, carrier: true, service: true, billedWeight: true, channel: true, marketplace: true, freight: true, fuel: true, residential: true, weightHandling: true, other: true, customerFreight: true, warranty: true },
    });
    // a report imported before USPS labels got their channel (Customer_Number): filtering it would keep only the
    // ticked channels' UPS packages and make UPS look like our habit, so every package counts until it's imported again
    const usps = rows.filter((r) => r.carrier === "USPS");
    if (set && usps.length && usps.every((r) => !r.channel)) {
      let stale = await unfilteredMix(meta, s.blend, reportCharges);
      if (stale) stale = { ...stale, filter: { include: s.blend.channels?.include ?? [], applied: false, reason: "reimport", kept: 0, total: rows.length, chargesFiltered: false } };
      mixCache.clear();
      mixCache.set(key, { at: Date.now(), mix: stale });
      return stale;
    }
    const include = s.blend.channels?.include ?? [];
    let mix: MixData | null;
    const { agg, upsCharges, kept, expedited, paid, channels } = aggFromPackages(rows, set, skipWarranty);
    if (rows.length && kept) {
      mix = mixFrom(agg, meta, { blend: s.blend, upsCharges: upsCharges ?? reportCharges, expedited: { counts: expedited, paid, channels } });
      if (set) mix = { ...mix, filter: { include, applied: true, kept, total: rows.length, chargesFiltered: !!upsCharges } };
      if (!mix.shipments) mix = null;
    } else if (rows.length && set) {
      // none of the ticked channels is in the report (renamed, or a typo): every package counts, and the page says so
      mix = await unfilteredMix(meta, s.blend, reportCharges);
      if (mix) mix = { ...mix, filter: { include, applied: false, reason: "no-match", kept: 0, total: rows.length, chargesFiltered: false } };
    } else {
      mix = await unfilteredMix(meta, s.blend, reportCharges);
      if (mix && set) mix = { ...mix, filter: { include, applied: false, reason: "no-packages", kept: 0, total: 0, chargesFiltered: false } };
    }
    mixCache.clear();
    mixCache.set(key, { at: Date.now(), mix });
    return mix;
  }
  return unfilteredMix(meta, s.blend, reportCharges);
}

async function unfilteredMix(meta: { reportId: string; dateFrom: string | null; dateTo: string | null }, blend: BlendSettings, upsCharges: Record<string, UpsCharges> | null) {
  const method = expeditedMethod(blend);
  const [rows, exp, byChannel] = await Promise.all([
    prisma.shippingHistoryAgg.groupBy({ by: ["origin", "zone", "carrier", "service", "weight"], where: { reportId: meta.reportId }, _sum: { count: true } }),
    method === "full"
      ? Promise.resolve([])
      : prisma.shippingPackage.groupBy({ by: ["origin", "carrier", "billedWeight"], where: { reportId: meta.reportId, customerFreight: { gt: 0 } }, _count: { _all: true }, _sum: { customerFreight: true } }),
    method === "net"
      ? prisma.shippingPackage.groupBy({ by: ["origin", "billedWeight", "channel"], where: { reportId: meta.reportId, channel: { not: null } }, _count: { _all: true }, _sum: { customerFreight: true } })
      : Promise.resolve([]),
  ]);
  const channels: ChannelPaid = {};
  for (const c of byChannel) addChannelPaid(channels, c.channel, c.origin, c.billedWeight, Math.max(0, c._sum.customerFreight ?? 0), c._count._all);
  const expedited: BandCounts = {};
  const paid: Record<string, number[]> = {};
  for (const e of exp) {
    addBandCount(expedited, e.origin, e.carrier, e.billedWeight, e._count._all);
    (paid[e.origin] ??= WEIGHT_BANDS.map(() => 0))[bandIndex(e.billedWeight)] += e._sum.customerFreight ?? 0;
  }
  const mix = mixFrom(
    rows.map((r) => ({ origin: r.origin, zone: r.zone, carrier: r.carrier, service: r.service, weight: Number(r.weight), count: r._sum.count ?? 0 })),
    meta,
    { blend, upsCharges, expedited: { counts: expedited, paid, channels: byChannel.length ? channels : undefined } },
  );
  return mix.shipments ? mix : null;
}

/**
 * The share of a warehouse's shipments at this billed weight that went USPS: its own split for the weight band
 * when it has enough shipments there, else the company's, else null (no data: the cheaper carrier is used).
 */
export function uspsShareFor(mix: Pick<MixData, "carrierMix">, origin: string, lb: number): number | null {
  const i = bandIndex(lb);
  const own = mix.carrierMix[origin];
  if (own && own.ups[i] + own.usps[i] >= MIN_BAND_MIX_SHIPMENTS) return own.usps[i] / (own.ups[i] + own.usps[i]);
  let ups = 0, usps = 0;
  for (const m of Object.values(mix.carrierMix)) {
    ups += m.ups[i];
    usps += m.usps[i];
  }
  return ups + usps >= MIN_BAND_MIX_SHIPMENTS ? usps / (ups + usps) : null;
}

// ─── Warehouse share ─────────────────────────────────────────────────────────

export type ShareBasis = "shipments" | "few-shipments" | "stock-one" | "stock-both" | "company";
export type WarehouseShare = {
  shares: Record<string, number>;
  basis: ShareBasis;
  label: string;
  understates: boolean;
  /** The period the product's shipments cover (the cost report's dates), when they come from a cost report. */
  period?: string;
};

const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * How the product's orders split between warehouses:
 *  1. its own shipments last month that we paid for (UPS and USPS; collect/third-party left out, UPS not invoiced
 *     yet counted at the product's checked prepaid share), when there are at least 5;
 *  2. otherwise where it's stocked: one warehouse → 100% there; both → 100% from the one with the most stock
 *     (that's the warehouse that usually ships it);
 *  3. otherwise its few shipments, else the company-wide split.
 */
/**
 * A product's shipments last month that we paid for, per warehouse: all of them less the collect/third-party ones,
 * with UPS not invoiced yet counted at the product's checked prepaid share (as the carrier split does).
 */
export function ourShipments(inv: Pick<ItemInventory, "shipments" | "shipmentCarriers" | "collectShipments" | "pendingShipments">): Record<string, number> {
  const { rate } = pendingAsOurs(inv.shipmentCarriers);
  return Object.fromEntries(
    Object.entries(inv.shipments ?? {}).map(([o, n]) => {
      const pending = inv.pendingShipments?.[o] ?? 0;
      return [o, Math.max(0, n - (inv.collectShipments?.[o] ?? 0) - (rate == null ? 0 : pending * (1 - rate)))];
    }),
  );
}

export function warehouseShare(inv: ItemInventory | null | undefined, mix: Pick<MixData, "originSplit">, origins: { code: string; name: string }[]): WarehouseShare {
  const share = shareOf(inv, mix, origins);
  return inv?.shipmentPeriod ? { ...share, period: inv.shipmentPeriod } : share;
}

function shareOf(inv: ItemInventory | null | undefined, mix: Pick<MixData, "originSplit">, origins: { code: string; name: string }[]): WarehouseShare {
  const name = (c: string) => origins.find((o) => o.code === c)?.name ?? c;
  const codes = origins.map((o) => o.code);
  const company = (label: string): WarehouseShare => {
    const known = codes.filter((c) => (mix.originSplit[c] ?? 0) > 0);
    const sum = known.reduce((a, c) => a + mix.originSplit[c], 0);
    return { shares: Object.fromEntries(known.map((c) => [c, mix.originSplit[c] / sum])), basis: "company", label, understates: false };
  };
  if (!inv || !inv.fetchedAt) return company(inv?.error ? `No Mango data (${inv.error}): company-wide split` : "No Mango data yet: company-wide split");

  const ours = ourShipments(inv);
  const shipped = codes.filter((c) => (ours[c] ?? 0) > 0);
  const nShip = shipped.reduce((a, c) => a + ours[c], 0);
  const fromShipments = (basis: ShareBasis): WarehouseShare => {
    const shares = Object.fromEntries(shipped.map((c) => [c, ours[c] / nShip]));
    const top = shipped.sort((a, b) => shares[b] - shares[a])[0];
    // our shipments only, by carrier (collect/third-party ones aren't mentioned: the footnote accounts for them)
    const usps = (inv.shipmentCarriers?.USPS ?? 0) + (inv.shipmentCarriers?.["USPS expedited"] ?? 0);
    const n = Math.max(1, Math.round(nShip)), ups = Math.max(0, n - usps);
    const known = Object.values(inv.shipmentCarriers ?? {}).some((x) => x > 0);
    const kind = !known || (usps && ups) ? "" : usps ? " USPS" : " UPS";
    const how = known && usps && ups ? ` (${usps} USPS, ${ups} UPS)` : "";
    const when = inv.shipmentPeriod ? ` (${inv.shipmentPeriod})` : " last month";
    const label = `${basis === "few-shipments" ? "From only" : "From"} ${n} of our${kind} shipment${n === 1 ? "" : "s"}${when}${how}: ${shipped.length === 1 ? `all ${name(top)}` : `${pct(shares[top])} ${name(top)}`}`;
    return { shares, basis, label, understates: false };
  };
  const tooFew = nShip > 0 ? ` (too few of our own shipments ${inv.shipmentPeriod ? `in ${inv.shipmentPeriod}` : "last month"} to use their split)` : "";
  if (nShip >= MIN_OWN_SHIPMENTS) return fromShipments("shipments");

  const stocked = codes.filter((c) => (inv.stock[c]?.onHand ?? 0) > 0);
  if (stocked.length === 1) {
    return {
      shares: { [stocked[0]]: 1 },
      basis: "stock-one",
      label: `Stocked in ${name(stocked[0])} only${tooFew}`,
      understates: true,
    };
  }
  if (stocked.length > 1) {
    // the warehouse holding most of the stock usually ships the order
    const total = stocked.reduce((a, c) => a + inv.stock[c].onHand, 0);
    const ranked = [...stocked].sort((a, b) => inv.stock[b].onHand - inv.stock[a].onHand);
    if (inv.stock[ranked[0]].onHand === inv.stock[ranked[1]].onHand) return { ...company("Stocked equally in both: company-wide split"), basis: "stock-both" };
    const top = ranked[0];
    return {
      shares: { [top]: 1 },
      basis: "stock-both",
      label: `Stocked in both; ships from ${name(top)}, which has most of the stock (${pct(inv.stock[top].onHand / total)}). Uses ${name(top)}'s usual zone mix, so it may understate the cost`,
      understates: true,
    };
  }
  if (nShip > 0) return fromShipments("few-shipments");
  return company("No stock or shipment data in Mango: company-wide split");
}

// ─── The blend ───────────────────────────────────────────────────────────────

/** `fromChart`: the rate chart's price, used when the live quote is missing (it has no box size, so no USPS nonstandard fee). */
export type ProductRate = { origin: string; zone: number; service: string; amount: number | null; fromChart?: boolean };
export type BlendCell = { origin: string; zone: number; weight: number; cost: number | null };
export type BlendedCost = {
  cost: number | null;
  best: number | null;
  worst: number | null;
  /** Share of the weighting that had a price (below 80% the cost is flagged incomplete). */
  coverage: number;
  incomplete: boolean;
  share: WarehouseShare;
  /**
   * How carriers were chosen, and each warehouse's USPS share when the actual carrier mix was used. `source`:
   * "product" = the product's own UPS/USPS shipments last month; "warehouse" = the warehouse's split at its weight;
   * "cheapest" = the cheaper carrier (chosen in Settings, or no shipments to go by).
   */
  carrier: { method: CarrierMethod; source: "product" | "warehouse" | "cheapest"; shipments?: { ups: number; usps: number }; uspsShare: Record<string, number | null>; upsUplift: Record<string, number> };
  /**
   * The cheaper carrier for this product: USPS vs UPS (home/business blend by the residential share, plus the
   * surcharge ratio), each averaged over the same orders (warehouse split × zone mix, cells priced on both). Null
   * when no cell has both prices.
   */
  cheapest: { carrier: "USPS" | "UPS"; usps: number; ups: number } | null;
  cells: BlendCell[];
  /** USPS nonstandard fee (length/volume) for this product's box; 0 when none or off. Live USPS quotes already include it. */
  uspsFee: number;
  /** How many USPS prices the fee was added to: those from the rate chart (no live quote). */
  uspsFeeAddedTo: number;
  /** The carrier cost before what customers paid to expedite is taken off (equals `cost` unless the method is "net"). */
  gross: number | null;
  /**
   * How packages the customer paid to expedite count (Settings). With "net", `credit` is what customers paid per
   * shipment, taken off the cost: from the product's own shipments in a cost report when it has at least 5
   * ("product"), else from its warehouses' packages at its weight ("warehouse").
   */
  expedited: {
    method: ExpeditedMethod;
    credit: number;
    source: "product" | "channels" | "warehouse" | null;
    shipments?: number;
    paid?: number;
    /** With "channels": the product's shipments last month per channel, and what each channel's customers paid per package. */
    channels?: { name: string; shipments: number; rate: number | null }[];
  };
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const minOf = (...v: (number | null | undefined)[]) => {
  const xs = v.filter((x): x is number => x != null && Number.isFinite(x));
  return xs.length ? Math.min(...xs) : null;
};

/** Weighted average of two prices, falling back to whichever one exists. */
const mixOf = (share: number, a: number | null, b: number | null) => (a == null ? b : b == null ? a : share * a + (1 - share) * b);

/**
 * Cost of one warehouse/zone cell. UPS prices are first raised by `upsUplift` (surcharges the quotes leave out).
 *  - no `uspsShare` (cheapest carrier): the cheaper carrier for home and business addresses, weighted by the residential share;
 *  - with `uspsShare` (actual carrier mix): that share at the USPS price, the rest at UPS (residential/commercial blend).
 */
export function cellCost(
  prices: { usps: number | null; com: number | null; res: number | null },
  resShare: number,
  opts: { uspsShare?: number | null; upsUplift?: number } = {},
): number | null {
  const k = 1 + (opts.upsUplift ?? 0);
  const com = prices.com == null ? null : prices.com * k;
  const res = prices.res == null ? null : prices.res * k;
  if (opts.uspsShare != null) return mixOf(opts.uspsShare, prices.usps, mixOf(resShare, res, com));
  return mixOf(resShare, minOf(prices.usps, res), minOf(prices.usps, com));
}

/**
 * A product's billable weight on each carrier. UPS rounds each side up to a whole inch and bills whole pounds, so a
 * 0.3 lb part in a 9.5 × 6.5 × 1.6 in. box bills 2 lb at UPS but 0.3 lb at USPS.
 */
export type BilledWeights = { ups: number | null; usps: number | null };

/**
 * How each warehouse's cells are priced for a product (no weights: cheapest carrier, overall surcharge ratio).
 *  - The carrier split comes from the band of the USPS billable weight (else UPS's): it's the package's real
 *    weight class, the one the warehouse picks a carrier by. Banding by UPS's rounded-up weight put light
 *    parts with the 1–5 lb packages, which go UPS far more often.
 *  - The UPS surcharge ratio comes from the band of the UPS billable weight, the weight UPS charges at.
 */
function cellOpts(mix: MixData, origin: string, w: Partial<BilledWeights> | null | undefined, method: CarrierMethod) {
  const upsLb = w?.ups ?? w?.usps ?? null;
  const carrierLb = w?.usps ?? w?.ups ?? null;
  const upsUplift = upsLb == null ? (mix.upsUplift[origin] ?? 0) : (mix.upsUpliftByBand[origin]?.[bandIndex(upsLb)] ?? mix.upsUplift[origin] ?? 0);
  return { upsUplift, uspsShare: method === "actual-mix" && carrierLb != null ? uspsShareFor(mix, origin, carrierLb) : null };
}

/**
 * The product's own USPS share, from its UPS and USPS shipments last month (Mango) that we paid for, when it has at
 * least MIN_OWN_SHIPMENTS of them; otherwise null and the warehouse's split at its weight is used.
 */
export function ownUspsShare(carriers: Record<string, number> | null | undefined): { share: number; ups: number; usps: number } | null {
  // collect/third-party UPS shipments are left out: the customer chose the carrier, and we didn't pay for them
  const ups = (carriers?.UPS ?? 0) + pendingAsOurs(carriers).ours, usps = carriers?.USPS ?? 0;
  return ups + usps >= MIN_OWN_SHIPMENTS ? { share: usps / (ups + usps), ups, usps } : null;
}

/**
 * A product's own shipments in a cost report (see adjustInventory) and what customers paid to expedite on them, and
 * its shipments last month per channel.
 */
export type OwnCustomerPaid = { customerPaid: number; shipments: number; channels?: Record<string, number> };

/**
 * With the expedited method "net": what customers paid per shipment, to take off a product's cost (see
 * BlendedCost.expedited), in this order: the product's own shipments in a cost report (5 or more); else its channels
 * last month, each at what that channel's customers paid per package at its weight; else its warehouses' packages at
 * its weight.
 */
export function expeditedCredit(mix: MixData, share: WarehouseShare, weights?: Partial<BilledWeights> | null, own?: OwnCustomerPaid | null): BlendedCost["expedited"] {
  const method = expeditedMethod(mix.blend);
  if (method !== "net") return { method, credit: 0, source: null };
  if (own && own.shipments >= MIN_OWN_SHIPMENTS) return { method, credit: round2(own.customerPaid / own.shipments), source: "product", shipments: own.shipments, paid: own.customerPaid };
  const lb = weights?.usps ?? weights?.ups ?? null;
  const origins = Object.entries(share.shares).filter(([, s]) => s > 0);
  const totalShare = origins.reduce((a, [, s]) => a + s, 0);
  /** The warehouse's packages at this weight (at every weight when there's none). */
  const warehouseRate = (origin: string) => {
    if (lb != null) return customerPaidFor(mix, origin, lb);
    const paid = (mix.customerPaid?.[origin] ?? []).reduce((a, x) => a + x, 0);
    const m = mix.carrierMix[origin];
    const n = m ? [...m.ups, ...m.usps].reduce((a, x) => a + x, 0) : 0;
    return n ? paid / n : 0;
  };
  const acrossWarehouses = (rate: (origin: string) => number) => (totalShare ? origins.reduce((a, [o, s]) => a + s * rate(o), 0) / totalShare : 0);
  const chans = Object.entries(own?.channels ?? {}).filter(([, n]) => n > 0);
  const nChan = chans.reduce((a, [, n]) => a + n, 0);
  if (nChan && mix.channelPaid) {
    const rows = chans
      .map(([name, n]) => {
        const channelRate = (o: string) => (lb == null ? channelOverall(mix, name) : channelPaidFor(mix, name, o, lb));
        // a channel not in the cost report: its share takes the warehouse's rate
        const known = channelOverall(mix, name) != null;
        const value = acrossWarehouses((o) => channelRate(o) ?? warehouseRate(o));
        return { name, shipments: n, rate: known ? round2(value) : null, value };
      })
      .sort((a, b) => b.shipments - a.shipments);
    const credit = rows.reduce((a, r) => a + (r.shipments / nChan) * r.value, 0);
    return { method, credit: round2(credit), source: "channels", shipments: nChan, channels: rows.map(({ name, shipments, rate }) => ({ name, shipments, rate })) };
  }
  return { method, credit: round2(acrossWarehouses(warehouseRate)), source: "warehouse" };
}

/** What a channel's customers paid per package over all of its packages (no weight to go by). */
function channelOverall(mix: Pick<MixData, "channelPaid">, channel: string): number | null {
  const c = mix.channelPaid?.[normChannel(channel)];
  if (!c) return null;
  let n = 0, paid = 0;
  for (const m of Object.values(c)) {
    n += m.n.reduce((a, x) => a + x, 0);
    paid += m.paid.reduce((a, x) => a + x, 0);
  }
  return n ? paid / n : null;
}

/** `uspsFee`: the USPS nonstandard fee for the product's box (`uspsNonstandardFee`), added to USPS prices from the rate chart only (live quotes include it). */
export function blendedCost(rates: ProductRate[], mix: MixData, share: WarehouseShare, weights?: BilledWeights | null, ownCarriers?: Record<string, number> | null, ownPaid?: OwnCustomerPaid | null, uspsFee = 0): BlendedCost {
  const price = new Map(rates.map((r) => [`${r.origin}|${r.zone}|${r.service}`, r.amount]));
  const chartPriced = new Set(rates.filter((r) => r.fromChart).map((r) => `${r.origin}|${r.zone}|${r.service}`));
  let feeAdded = 0;
  const cells: BlendCell[] = [];
  let weighted = 0, covered = 0, totalWeight = 0;
  let best: number | null = null, worst: number | null = null;
  let both = 0, uspsSum = 0, upsSum = 0;
  const own = mix.blend.carrierMethod === "actual-mix" ? ownUspsShare(ownCarriers) : null;
  const carrier: BlendedCost["carrier"] = { method: mix.blend.carrierMethod, source: own ? "product" : "cheapest", ...(own ? { shipments: { ups: own.ups, usps: own.usps } } : {}), uspsShare: {}, upsUplift: {} };
  for (const [origin, s] of Object.entries(share.shares)) {
    if (s <= 0) continue;
    const opts = cellOpts(mix, origin, weights, mix.blend.carrierMethod);
    if (own) opts.uspsShare = own.share;
    else if (opts.uspsShare != null) carrier.source = "warehouse";
    carrier.uspsShare[origin] = opts.uspsShare;
    carrier.upsUplift[origin] = opts.upsUplift;
    for (const zone of ZONES) {
      const w = s * (mix.zoneMix[origin]?.[zone] ?? 0);
      if (w <= 0) continue;
      const get = (svc: string) => price.get(`${origin}|${zone}|${svc}`) ?? null;
      const ga = get("GROUND_ADVANTAGE");
      const addFee = ga != null && uspsFee > 0 && chartPriced.has(`${origin}|${zone}|GROUND_ADVANTAGE`);
      if (addFee) feeAdded++;
      const prices = { usps: ga == null ? null : addFee ? ga + uspsFee : ga, com: get("GROUND_COM"), res: get("GROUND_RES") };
      const cost = cellCost(prices, mix.resShare[origin] ?? 0.5, opts);
      const ups = cellCost(prices, mix.resShare[origin] ?? 0.5, { ...opts, uspsShare: 0 });
      if (prices.usps != null && ups != null && (prices.com != null || prices.res != null)) {
        both += w;
        uspsSum += w * prices.usps;
        upsSum += w * ups;
      }
      cells.push({ origin, zone, weight: w, cost: cost == null ? null : round2(cost) });
      totalWeight += w;
      if (cost == null) continue;
      weighted += w * cost;
      covered += w;
      best = best == null ? cost : Math.min(best, cost);
      worst = worst == null ? cost : Math.max(worst, cost);
    }
  }
  const coverage = totalWeight ? covered / totalWeight : 0;
  const gross = covered ? round2(weighted / covered) : null;
  const expedited = expeditedCredit(mix, share, weights, ownPaid);
  // "net": what customers paid to expedite comes off (never below 0)
  const net = (x: number | null) => (x == null ? null : round2(Math.max(0, x - expedited.credit)));
  return {
    cost: net(gross),
    gross,
    expedited,
    best: net(best),
    worst: net(worst),
    coverage: Math.round(coverage * 1000) / 1000,
    incomplete: coverage < COVERAGE_OK,
    share,
    carrier,
    cheapest: both ? { carrier: uspsSum <= upsSum ? "USPS" : "UPS", usps: round2(uspsSum / both), ups: round2(upsSum / both) } : null,
    cells,
    uspsFee: round2(uspsFee),
    uspsFeeAddedTo: feeAdded,
  };
}

// ─── Reality check ───────────────────────────────────────────────────────────

export const WEIGHT_BANDS = [
  { label: "Under 1 lb", min: 0, max: 1 },
  { label: "1–5 lb", min: 1, max: 5 },
  { label: "5–10 lb", min: 5, max: 10 },
  { label: "10–20 lb", min: 10, max: 20 },
  { label: "20–50 lb", min: 20, max: 50 },
  { label: "50–150 lb", min: 50, max: 150 },
] as const;
export const MIN_BAND_SHIPMENTS = 20;
export const RELIABLE_PCT = 10;

type HistRow = { carrier: string; service: string; origin: string; zone: number; weight: number; count: number; total: number };
type ChartCell = { service: string; origin: string; zone: number; weight: number; amount: number | null };

/**
 * Checks the METHOD (not each product): for each weight band, the blended cost the chart gives for the
 * band's shipments vs what we actually paid per package for them. Model and actual use the same
 * shipments, so the difference is the method plus the chart against reality (surcharges, carrier choice).
 * Both carrier methods are worked out: "at our actual carrier mix" and "if everything went on the cheapest
 * carrier". The gap between them is what carrier choice cost over the report's period.
 */
export function realityCheck(history: HistRow[], chart: ChartCell[], mix: MixData) {
  const at = new Map(chart.map((c) => [`${c.service}|${c.origin}|${c.zone}|${c.weight}`, c.amount]));
  const modelAt = (lb: number, method: CarrierMethod) => {
    let sum = 0, w = 0;
    for (const [origin, s] of Object.entries(mix.originSplit)) {
      const opts = cellOpts(mix, origin, { ups: lb, usps: lb }, method);
      for (const zone of ZONES) {
        const weight = s * (mix.zoneMix[origin]?.[zone] ?? 0);
        if (weight <= 0) continue;
        const u = upsTier(lb), p = uspsTier(lb);
        const cost = cellCost(
          { usps: at.get(`GROUND_ADVANTAGE|${origin}|${zone}|${p}`) ?? null, com: at.get(`GROUND_COM|${origin}|${zone}|${u}`) ?? null, res: at.get(`GROUND_RES|${origin}|${zone}|${u}`) ?? null },
          mix.resShare[origin] ?? 0.5,
          opts,
        );
        if (cost == null) continue;
        // "net": less what customers paid to expedite, per package at this weight
        sum += weight * (cost - customerPaidFor(mix, origin, lb));
        w += weight;
      }
    }
    return w ? sum / w : null;
  };
  const cache = new Map<string, number | null>();
  const cached = (lb: number, method: CarrierMethod) => {
    const k = `${method}|${lb}`;
    if (!cache.has(k)) cache.set(k, modelAt(lb, method));
    return cache.get(k)!;
  };
  const pctOff = (model: number | null, actual: number | null, enough: boolean) => (enough && model != null && actual ? Math.round(((model - actual) / actual) * 1000) / 10 : null);
  const selected = mix.blend.carrierMethod;
  const bands = WEIGHT_BANDS.map((b, i) => {
    let n = 0, actual = 0;
    const sums = { "actual-mix": { total: 0, n: 0 }, cheapest: { total: 0, n: 0 } };
    let choice = 0;
    for (const r of history) {
      if (bandIndex(r.weight) !== i || r.weight > b.max) continue;
      n += r.count;
      actual += r.total;
      const m = cached(r.weight, "actual-mix");
      const c = cached(r.weight, "cheapest");
      if (m != null) {
        sums["actual-mix"].total += m * r.count;
        sums["actual-mix"].n += r.count;
      }
      if (c != null) {
        sums.cheapest.total += c * r.count;
        sums.cheapest.n += r.count;
      }
      if (m != null && c != null) choice += (m - c) * r.count;
    }
    const actualAvg = n ? actual / n : null;
    const avg = (k: CarrierMethod) => (sums[k].n ? sums[k].total / sums[k].n : null);
    const mixAvg = avg("actual-mix"), cheapAvg = avg("cheapest"), modelAvg = avg(selected);
    const enough = n >= MIN_BAND_SHIPMENTS && modelAvg != null && actualAvg != null;
    const r2 = (x: number | null) => (x == null ? null : round2(x));
    return {
      label: b.label,
      shipments: n,
      actual: r2(actualAvg),
      /** The selected method's cost (Settings), and its difference from what we paid. */
      model: r2(modelAvg),
      diffPct: pctOff(modelAvg, actualAvg, enough),
      actualMix: r2(mixAvg),
      actualMixPct: pctOff(mixAvg, actualAvg, n >= MIN_BAND_SHIPMENTS),
      cheapest: r2(cheapAvg),
      cheapestPct: pctOff(cheapAvg, actualAvg, n >= MIN_BAND_SHIPMENTS),
      /** What shipping at our actual carrier mix cost over the cheapest carrier, for the band's shipments. */
      carrierChoice: Math.round(choice),
      enough,
    };
  });
  const weighted = (pct: (b: (typeof bands)[number]) => number | null) => {
    const used = bands.filter((b) => pct(b) != null);
    const n = used.reduce((a, b) => a + b.shipments, 0);
    return n ? Math.round((used.reduce((a, b) => a + Math.abs(pct(b)!) * b.shipments, 0) / n) * 10) / 10 : null;
  };
  const overallPct = weighted((b) => (b.enough ? b.diffPct : null));
  const surcharge = mix.blend.upsSurcharges ? (mix.upsCharges ? "on" : "no-data") : "off";
  return {
    bands,
    overallPct,
    reliable: overallPct != null && overallPct <= RELIABLE_PCT,
    method: selected,
    actualMixPct: weighted((b) => b.actualMixPct),
    cheapestPct: weighted((b) => b.cheapestPct),
    carrierChoice: bands.reduce((a, b) => a + b.carrierChoice, 0),
    surcharge,
    upsUplift: mix.upsUplift,
    upsUpliftByBand: mix.upsUpliftByBand,
  };
}
export type RealityCheck = ReturnType<typeof realityCheck>;
