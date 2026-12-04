import type { BlendSettings, ChannelFilter, ExpeditedMethod } from "@/lib/settings";
import type { ShipmentRecord } from "@/lib/shipping/mango-inventory-parse";

// Settings → Blended cost method → "Only count selected channels". Some customers ship prepaid on our account under
// agreements that force a carrier (retailer routing guides); with the filter on, only the ticked channels feed the
// model. A package's channel is its UPS reference 5, else its marketplace; a Mango shipment's is the cost report's
// channel for its tracking number, else Mango's marketplace. Names match case-insensitively; no channel = left out.

export const normChannel = (s: string) => s.trim().toLowerCase();

/** How packages the customer paid to expedite count (Settings → Blended cost method); net of what they paid by default. */
export const expeditedMethod = (b: Pick<BlendSettings, "expedited"> | null | undefined): ExpeditedMethod => b?.expedited ?? "net";

/** The channels to count, or null when every package counts (filter off, or nothing ticked). */
export function includedChannels(f: ChannelFilter | null | undefined): Set<string> | null {
  if (!f?.enabled) return null;
  const set = new Set(f.include.map(normChannel).filter(Boolean));
  return set.size ? set : null;
}

/** A cost report package's channel: UPS reference 5, else Mango's Customer_Number (merged into `channel` when the report is read). */
export const packageChannel = (p: { channel: string | null }) => p.channel || null;

/** Whether a channel counts (always, when there's no filter). */
export const counts = (set: Set<string> | null, channel: string | null | undefined) => !set || (!!channel && set.has(normChannel(channel)));

/** What the cost reports say about a shipment, by tracking number: its channel and what the customer paid for expedited shipping. */
export type TrackingInfo = { channel: string | null; customerFreight: number | null };

/**
 * A Mango shipment's channel: the cost report's for its tracking number; for one not in a cost report yet, the channel
 * the cost report pairs with its marketplace (e.g. Homedepot → THD-ECOMM), else none.
 */
export const shipmentChannel = (s: Pick<ShipmentRecord, "tracking" | "marketplace">, byTracking: Map<string, TrackingInfo>, byMarketplace: Map<string, string> = new Map()) =>
  byTracking.get(s.tracking.toUpperCase())?.channel ?? (s.marketplace ? byMarketplace.get(s.marketplace.toLowerCase()) : undefined) ?? null;

/** Whether the customer paid for expedited shipping on this shipment (per the cost report). */
export const shipmentExpedited = (s: Pick<ShipmentRecord, "tracking">, byTracking: Map<string, TrackingInfo>) => (byTracking.get(s.tracking.toUpperCase())?.customerFreight ?? 0) > 0;

type Inv = {
  shipments: Record<string, number>;
  shipmentCarriers: Record<string, number>;
  collectShipments: Record<string, number>;
  pendingShipments: Record<string, number>;
  shipmentList: ShipmentRecord[];
};

/**
 * A product's shipment counts as the model uses them, rebuilt from its shipment list:
 *  - with the channel filter, only shipments from the included channels (`otherChannels` = how many were left out);
 *  - with the expedited method "exclude", a shipment whose customer paid for expedited shipping moves to "USPS
 *    expedited"/"UPS expedited": it still counts for the warehouse split, not the carrier split.
 * Also, over the counted shipments we paid for that are in a cost report (`pricedShipments`): how many the customer
 * paid to expedite (`expedited`) and what they paid in all (`customerPaid`), for the "net" method.
 * Counts are unchanged when neither applies, or for a product read before shipments were kept one by one
 * (`listMissing` is then set if the channel filter couldn't be applied).
 */
export function adjustInventory<T extends Inv>(
  item: T,
  set: Set<string> | null,
  byTracking: Map<string, TrackingInfo>,
  byMarketplace: Map<string, string> = new Map(),
  method: ExpeditedMethod = "net",
): T & { otherChannels: number; expedited: number; customerPaid: number; pricedShipments: number; channels: Record<string, number>; listMissing: boolean } {
  const hasShipments = Object.values(item.shipments ?? {}).some((n) => n > 0);
  const list = item.shipmentList ?? [];
  if (!list.length) return { ...item, otherChannels: 0, expedited: 0, customerPaid: 0, pricedShipments: 0, channels: {}, listMissing: !!set && hasShipments };
  const shipments: Record<string, number> = {}, carriers: Record<string, number> = {}, collect: Record<string, number> = {}, pending: Record<string, number> = {};
  let other = 0, expedited = 0, customerPaid = 0, priced = 0;
  // the product's channels last month (counted ones, ours to pay for; placed in a warehouse or not), for the "net" credit
  const channels: Record<string, number> = {};
  const seen = new Map<string, string>();
  for (const s of list) {
    if (s.kind === "UPS collect") continue;
    const ch = shipmentChannel(s, byTracking, byMarketplace);
    if (!ch || !counts(set, ch)) continue;
    const name = seen.get(normChannel(ch)) ?? ch;
    seen.set(normChannel(ch), name);
    channels[name] = (channels[name] ?? 0) + 1;
  }
  for (const s of list) {
    if (!s.origin || !s.kind) continue;
    if (!counts(set, shipmentChannel(s, byTracking, byMarketplace))) {
      other++;
      continue;
    }
    shipments[s.origin] = (shipments[s.origin] ?? 0) + 1;
    const info = s.kind !== "UPS collect" ? byTracking.get(s.tracking.toUpperCase()) : undefined;
    const exp = (info?.customerFreight ?? 0) > 0;
    if (info) priced++;
    if (exp) {
      expedited++;
      customerPaid += info!.customerFreight!;
    }
    const kind = exp && method === "exclude" ? (s.kind === "USPS" ? "USPS expedited" : "UPS expedited") : s.kind;
    carriers[kind] = (carriers[kind] ?? 0) + 1;
    if (kind === "UPS collect") collect[s.origin] = (collect[s.origin] ?? 0) + 1;
    if (kind === "UPS pending") pending[s.origin] = (pending[s.origin] ?? 0) + 1;
  }
  const stats = { otherChannels: other, expedited, customerPaid: Math.round(customerPaid * 100) / 100, pricedShipments: priced, channels, listMissing: false };
  // nothing to filter and nothing moved: keep Mango's own counts
  if (!set && !(method === "exclude" && expedited) && !(item as { fromReport?: boolean }).fromReport) return { ...item, ...stats };
  return { ...item, shipments, shipmentCarriers: carriers, collectShipments: collect, pendingShipments: pending, ...stats };
}

/**
 * Who a package went to, without naming a person: the destination company where one is kept (only for channels
 * ticked as business in Settings), else "<channel> customer" (e.g. "EBAY customer"), else "Customer".
 */
export const customerLabel = (r: { destCompany: string | null; channel: string | null }) =>
  r.destCompany || (r.channel ? `${r.channel} customer` : "Customer");
