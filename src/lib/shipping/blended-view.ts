import { prisma } from "@/lib/prisma";
import { uspsNonstandardFee, type Dims, type UspsFee } from "@/lib/shipping/dims";
import type { BlendSettings, ExpeditedMethod } from "@/lib/settings";
import { adjustInventory, counts as countsChannel, expeditedMethod, includedChannels, packageChannel, type TrackingInfo } from "@/lib/shipping/channel-filter";
import { getSetting, USPS_NONSTANDARD_DEFAULTS } from "@/lib/settings";
import { loadQuotes, loadHistory } from "@/lib/shipping/analysis";
import { loadInventory, type ItemInventory } from "@/lib/shipping/mango-inventory";
import { withReportShipments } from "@/lib/shipping/product-shipments";
import { blendedCost, loadMix, ourShipments, realityCheck, warehouseShare, type BilledWeights, type BlendCell, type BlendedCost, type MixData, type ProductRate } from "@/lib/shipping/blended-cost";

// Server-side reads that put the blended cost on screen: the per-product summary (Products table,
// detail dialog, CSV, Product quote) and the reality check card.

export type BlendSummary = {
  cost: number | null;
  best: number | null;
  worst: number | null;
  coverage: number;
  incomplete: boolean;
  basis: string;
  label: string;
  understates: boolean;
  shares: Record<string, number>;
  /** Carrier method used and each warehouse's USPS share / UPS surcharge ratio. */
  carrier: BlendedCost["carrier"];
  /** The cheaper carrier on average for this product (with each carrier's average). */
  cheapest: BlendedCost["cheapest"];
  /** USPS nonstandard fees for the product's box, added to its USPS prices (Settings → Blended cost method). */
  uspsFee?: UspsFee;
  /** How many USPS prices got the fee: those from the rate chart. Live USPS quotes already include it. */
  uspsFeeAddedTo?: number;
  stock: Record<string, { onHand: number; allocated: number }>;
  shipments: Record<string, number>;
  /** Shipments per carrier (see CARRIER_LABELS), and those billed collect or to a third party per warehouse. */
  shipmentCarriers: Record<string, number>;
  collectShipments: Record<string, number>;
  /** Shipments we paid for per warehouse (what the warehouse split uses). */
  ourShipments: Record<string, number>;
  /** Shipments whose customer paid for expedited shipping (out of the carrier split with the "exclude" method). */
  expeditedShipments: number;
  /** The carrier cost before what customers paid to expedite comes off, and how that's worked out (Settings). */
  gross: number | null;
  expedited: BlendedCost["expedited"];
  /** The channel filter (Settings), when on: the channels counted, whether it applied, and the product's shipments it left out. */
  channels: { include: string[]; applied: boolean; reason?: string; kept: number; total: number; otherShipments: number; listMissing: boolean } | null;
  otherShipments: number;
  inventoryAsOf: string | null;
  inventoryError: string | null;
  /** The cost report period the product's shipments cover, when they come from a cost report (else Mango's last month). */
  period?: string;
};
/** What the drill-down needs to load the shipments behind a blended cost. */
export type BlendDrill = { partNumber: string | null; weights: BilledWeights | null; dims?: Dims | null };
export type BlendDetail = BlendSummary & { cells: BlendCell[]; mixFrom: { dateFrom: string | null; dateTo: string | null }; drill: BlendDrill };

export type BlendContext = { mix: MixData | null; origins: { code: string; name: string }[]; inventory: Map<string, ItemInventory> };

export async function blendContext(parts: string[]): Promise<BlendContext> {
  const [mix, s, inventory] = await Promise.all([loadMix(), getSetting("shippingRates"), loadInventory(parts)]);
  return { mix, origins: s.origins, inventory: new Map((await withChannelFilter([...inventory.values()], s.blend, parts)).map((i) => [i.partNumber, i])) };
}

/**
 * Products' shipment counts with only the channels the filter counts (Settings → Blended cost method), each shipment's
 * channel taken from the cost report's record of its tracking number, else Mango's marketplace. Unchanged when the
 * filter is off.
 */
/**
 * Marketplace (as Mango names it, lower case) → the channel the newest cost report pairs with it most often (e.g.
 * homedepot → THD-ECOMM), for a product's shipments not in a cost report yet.
 */
export async function marketplaceChannels(): Promise<Map<string, string>> {
  const report = await prisma.shippingReport.findFirst({ where: { status: "READY" }, orderBy: { createdAt: "desc" }, select: { id: true } });
  const out = new Map<string, string>();
  if (!report) return out;
  const pairs = await prisma.shippingPackage.groupBy({ by: ["marketplace", "channel"], where: { reportId: report.id, marketplace: { not: null }, channel: { not: null } }, _count: { _all: true } });
  const best = new Map<string, number>();
  for (const p of pairs) {
    const k = p.marketplace!.toLowerCase();
    if ((best.get(k) ?? 0) < p._count._all) {
      best.set(k, p._count._all);
      out.set(k, p.channel!);
    }
  }
  return out;
}

export async function withChannelFilter(inventory: ItemInventory[], blend: Pick<BlendSettings, "channels" | "expedited"> | null | undefined, parts: string[] = []): Promise<ItemInventory[]> {
  // the shipments: the newest cost report's orders with the product, plus the inventory page's newer ones
  const { items } = await withReportShipments(inventory, parts);
  const set = includedChannels(blend?.channels);
  const method = expeditedMethod(blend);
  const trackings = [...new Set(items.flatMap((i) => (i.shipmentList ?? []).map((x) => x.tracking.toUpperCase())))];
  const byTracking = new Map<string, TrackingInfo>();
  for (let i = 0; i < trackings.length; i += 5000) {
    const rows = await prisma.shippingPackage.findMany({
      where: { tracking: { in: trackings.slice(i, i + 5000) } },
      select: { tracking: true, channel: true, marketplace: true, customerFreight: true },
      orderBy: { report: { createdAt: "asc" } }, // the newest report's record wins
    });
    for (const r of rows) byTracking.set(r.tracking.toUpperCase(), { channel: packageChannel(r), customerFreight: r.customerFreight });
  }
  const byMarketplace = await marketplaceChannels();
  return items.map((i) => {
    const f = adjustInventory(i, set, byTracking, byMarketplace, method);
    return { ...f, otherChannels: f.otherChannels, expeditedShipments: f.expedited, pricedShipments: f.pricedShipments, customerPaid: f.customerPaid, shipmentChannels: f.channels, channelListMissing: f.listMissing };
  });
}

/** A product's rate per warehouse/zone/service: the live quote, else the rate chart's price. */
export const rateOf = (q: { origin: string; zone: number; service: string; live: number | null; chart: number | null }): ProductRate => ({ origin: q.origin, zone: q.zone, service: q.service, amount: q.live ?? q.chart, fromChart: q.live == null && q.chart != null });

/**
 * `weights`: the product's billable weight per carrier, which pick the weight bands for the carrier mix and UPS surcharges.
 * `dims`: its box, which sets the USPS nonstandard fees (length over 22"/30", over 2 cubic feet).
 */
export function blendFor(ctx: BlendContext, partNumber: string | null, rates: ProductRate[], weights: BilledWeights | null, inv?: ItemInventory | null, dims?: Dims | null): BlendDetail | null {
  if (!ctx.mix) return null;
  const fee = uspsNonstandardFee(dims, { ...USPS_NONSTANDARD_DEFAULTS, ...ctx.mix.blend.uspsNonstandard });
  const item = inv !== undefined ? inv : partNumber ? (ctx.inventory.get(partNumber) ?? null) : null;
  const share = warehouseShare(item, ctx.mix, ctx.origins);
  const b = blendedCost(rates, ctx.mix, share, weights, item?.shipmentCarriers, item ? { customerPaid: item.customerPaid ?? 0, shipments: item.pricedShipments ?? 0, channels: item.shipmentChannels } : null, fee.total);
  return {
    cost: b.cost,
    best: b.best,
    worst: b.worst,
    coverage: b.coverage,
    incomplete: b.incomplete,
    basis: share.basis,
    label: share.label,
    understates: share.understates,
    shares: share.shares,
    ...(share.period ? { period: share.period } : {}),
    carrier: b.carrier,
    cheapest: b.cheapest,
    uspsFee: fee,
    uspsFeeAddedTo: b.uspsFeeAddedTo,
    stock: item?.stock ?? {},
    shipments: item?.shipments ?? {},
    shipmentCarriers: item?.shipmentCarriers ?? {},
    collectShipments: item?.collectShipments ?? {},
    ourShipments: item ? ourShipments(item) : {},
    expeditedShipments: item?.expeditedShipments ?? 0,
    gross: b.gross,
    expedited: b.expedited,
    channels: ctx.mix.filter
      ? { include: ctx.mix.filter.include, applied: ctx.mix.filter.applied, reason: ctx.mix.filter.reason, kept: ctx.mix.filter.kept, total: ctx.mix.filter.total, otherShipments: item?.otherChannels ?? 0, listMissing: item?.channelListMissing ?? false }
      : null,
    otherShipments: item?.otherShipments ?? 0,
    inventoryAsOf: item?.fetchedAt ?? null,
    inventoryError: item?.error ?? null,
    cells: b.cells,
    mixFrom: { dateFrom: ctx.mix.dateFrom, dateTo: ctx.mix.dateTo },
    drill: { partNumber, weights, dims: dims ?? null },
  };
}

export const summaryOf = (d: BlendDetail | null): BlendSummary | null => {
  if (!d) return null;
  const { cells: _cells, mixFrom: _mix, drill: _drill, ...rest } = d;
  void _cells;
  void _mix;
  void _drill;
  return rest;
};

/** Stored quotes of a Products run's items, as rates per item id. */
export async function ratesForItems(itemIds: string[]): Promise<Map<string, ProductRate[]>> {
  const out = new Map<string, ProductRate[]>();
  if (!itemIds.length) return out;
  const quotes = await prisma.productRateQuote.findMany({ where: { itemId: { in: itemIds } }, select: { itemId: true, origin: true, zone: true, service: true, amount: true, chart: true } });
  for (const q of quotes) {
    const list = out.get(q.itemId) ?? [];
    list.push(rateOf({ origin: q.origin, zone: q.zone, service: q.service, live: q.amount == null ? null : Number(q.amount), chart: q.chart == null ? null : Number(q.chart) }));
    out.set(q.itemId, list);
  }
  return out;
}

/** What we paid per carrier/service/warehouse/zone/weight, from the report's packages in the counted channels only. */
export type HistoryRow = { carrier: string; service: string; origin: string; zone: number; weight: number; count: number; total: number };

/**
 * Pure: what we paid per carrier/service/warehouse/zone/weight from package rows, in the counted channels. Packages the
 * customer paid to expedite: left out ("exclude", as the carrier mix leaves them out), at cost ("full"), or at cost
 * less what the customer paid ("net"). Also how many there were and what customers paid on them.
 */
export function historyFromPackages(
  rows: { carrier: string; service: string; origin: string; zone: number; billedWeight: number; cost: number; channel: string | null; customerFreight: number | null; warranty?: boolean }[],
  set: Set<string> | null,
  method: ExpeditedMethod = "net",
  skipWarranty = false,
) {
  const m = new Map<string, HistoryRow>();
  let expedited = 0, customerPaid = 0;
  for (const r of rows) {
    if (!countsChannel(set, packageChannel(r))) continue;
    if (skipWarranty && r.warranty) continue;
    const paid = r.customerFreight ?? 0;
    if (paid > 0) {
      expedited++;
      customerPaid += paid;
      if (method === "exclude") continue;
    }
    const k = [r.carrier, r.service, r.origin, r.zone, r.billedWeight].join("|");
    const h = m.get(k) ?? { carrier: r.carrier, service: r.service, origin: r.origin, zone: r.zone, weight: r.billedWeight, count: 0, total: 0 };
    h.count++;
    h.total += method === "net" ? r.cost - paid : r.cost;
    m.set(k, h);
  }
  return { history: [...m.values()], expedited, customerPaid: Math.round(customerPaid * 100) / 100 };
}

/**
 * What we paid for the reality check (and the Carrier choice report's model total): the report's packages, in the
 * counted channels when the channel filter applies, with packages the customer paid to expedite counted as the
 * expedited method says (so "paid" covers the same packages, the same way, as the model). Reports without package
 * rows fall back to their totals.
 */
export async function realityHistory(reportId: string, mix: MixData): Promise<{ history: HistoryRow[]; expedited: number; customerPaid: number }> {
  const s = await getSetting("shippingRates");
  const rows = await prisma.shippingPackage.findMany({ where: { reportId }, select: { carrier: true, service: true, origin: true, zone: true, billedWeight: true, cost: true, channel: true, customerFreight: true, warranty: true } });
  if (!rows.length) return { history: (await loadHistory(reportId)).map((h) => ({ ...h, total: h.avg * h.count })), expedited: 0, customerPaid: 0 };
  return historyFromPackages(rows, mix.filter?.applied ? includedChannels(s.blend.channels) : null, expeditedMethod(mix.blend), mix.blend.warranty === false);
}

/** The reality check card: newest cost report vs the newest finished quote run (live preferred). */
export async function loadRealityCheck() {
  const [mix, report, run, s] = await Promise.all([
    loadMix(),
    prisma.shippingReport.findFirst({ where: { status: "READY" }, orderBy: { createdAt: "desc" }, select: { id: true, dateFrom: true, dateTo: true } }),
    prisma.shippingQuoteRun.findFirst({ where: { status: "READY" }, orderBy: [{ mode: "asc" }, { createdAt: "desc" }], select: { id: true, mode: true, createdAt: true } }), // "live" sorts before "simulated"
    getSetting("shippingRates"),
  ]);
  if (!mix || !report || !run) return null;
  const [{ history, expedited, customerPaid }, quotes] = await Promise.all([realityHistory(report.id, mix), loadQuotes(run.id)]);
  const check = realityCheck(
    history,
    quotes.map((q) => ({ service: q.service, origin: q.origin, zone: q.zone, weight: q.weight, amount: q.amount })),
    mix,
  );
  return { ...check, filter: mix.filter ?? null, expedited: { method: expeditedMethod(mix.blend), packages: expedited, customerPaid }, reportFrom: report.dateFrom?.toISOString() ?? null, reportTo: report.dateTo?.toISOString() ?? null, runAt: run.createdAt.toISOString(), runMode: run.mode, origins: s.origins.map((o) => ({ code: o.code, name: o.name })) };
}
export type RealityCheckView = NonNullable<Awaited<ReturnType<typeof loadRealityCheck>>>;
