import type { ChannelFilter } from "@/lib/settings";
import type { ShipmentRecord } from "@/lib/shipping/mango-inventory-parse";

// Settings → Blended cost method → "Only count selected channels". Some customers ship prepaid on our account under
// agreements that force a carrier (retailer routing guides); with the filter on, only the ticked channels feed the
// model. A package's channel is its UPS reference 5, else its marketplace; a Mango shipment's is the cost report's
// channel for its tracking number, else Mango's marketplace. Names match case-insensitively; no channel = left out.

export const normChannel = (s: string) => s.trim().toLowerCase();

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
 *  - a shipment whose customer paid for expedited shipping moves to "USPS expedited"/"UPS expedited": it still counts
 *    for the warehouse split, not the carrier split (`expedited` = how many).
 * Unchanged when neither applies, or for a product read before shipments were kept one by one (`listMissing` is then
 * set if the channel filter couldn't be applied).
 */
export function adjustInventory<T extends Inv>(item: T, set: Set<string> | null, byTracking: Map<string, TrackingInfo>, byMarketplace: Map<string, string> = new Map()): T & { otherChannels: number; expedited: number; listMissing: boolean } {
  const hasShipments = Object.values(item.shipments ?? {}).some((n) => n > 0);
  const list = item.shipmentList ?? [];
  if (!list.length) return { ...item, otherChannels: 0, expedited: 0, listMissing: !!set && hasShipments };
  if (!set && !list.some((s) => s.kind && s.kind !== "UPS collect" && shipmentExpedited(s, byTracking))) return { ...item, otherChannels: 0, expedited: 0, listMissing: false };
  const shipments: Record<string, number> = {}, carriers: Record<string, number> = {}, collect: Record<string, number> = {}, pending: Record<string, number> = {};
  let other = 0, expedited = 0;
  for (const s of list) {
    if (!s.origin || !s.kind) continue;
    if (!counts(set, shipmentChannel(s, byTracking, byMarketplace))) {
      other++;
      continue;
    }
    shipments[s.origin] = (shipments[s.origin] ?? 0) + 1;
    const exp = s.kind !== "UPS collect" && shipmentExpedited(s, byTracking);
    const kind = exp ? (s.kind === "USPS" ? "USPS expedited" : "UPS expedited") : s.kind;
    if (exp) expedited++;
    carriers[kind] = (carriers[kind] ?? 0) + 1;
    if (kind === "UPS collect") collect[s.origin] = (collect[s.origin] ?? 0) + 1;
    if (kind === "UPS pending") pending[s.origin] = (pending[s.origin] ?? 0) + 1;
  }
  return { ...item, shipments, shipmentCarriers: carriers, collectShipments: collect, pendingShipments: pending, otherChannels: other, expedited, listMissing: false };
}

/**
 * Who a package went to, without naming a person: the destination company where one is kept (only for channels
 * ticked as business in Settings), else "<channel> customer" (e.g. "EBAY customer"), else "Customer".
 */
export const customerLabel = (r: { destCompany: string | null; channel: string | null }) =>
  r.destCompany || (r.channel ? `${r.channel} customer` : "Customer");
