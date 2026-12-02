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

/** A cost report package's channel: UPS reference 5, else the marketplace. */
export const packageChannel = (p: { channel: string | null; marketplace: string | null }) => p.channel || p.marketplace || null;

/** Whether a channel counts (always, when there's no filter). */
export const counts = (set: Set<string> | null, channel: string | null | undefined) => !set || (!!channel && set.has(normChannel(channel)));

/** A Mango shipment's channel: the cost report's for its tracking number, else Mango's marketplace. */
export const shipmentChannel = (s: Pick<ShipmentRecord, "tracking" | "marketplace">, byTracking: Map<string, string | null>) => {
  const known = byTracking.get(s.tracking.toUpperCase());
  return known ?? s.marketplace ?? null;
};

type Inv = {
  shipments: Record<string, number>;
  shipmentCarriers: Record<string, number>;
  collectShipments: Record<string, number>;
  pendingShipments: Record<string, number>;
  shipmentList: ShipmentRecord[];
};

/**
 * A product's shipment counts with only the included channels, rebuilt from its shipment list. `otherChannels` is how
 * many placed shipments were left out. Without a filter, or for a product read before shipments were kept one by one
 * (`listMissing`), the counts are returned unchanged.
 */
export function channelFilteredInventory<T extends Inv>(item: T, set: Set<string> | null, byTracking: Map<string, string | null>): T & { otherChannels: number; listMissing: boolean } {
  const hasShipments = Object.values(item.shipments ?? {}).some((n) => n > 0);
  if (!set) return { ...item, otherChannels: 0, listMissing: false };
  if (!item.shipmentList?.length) return { ...item, otherChannels: 0, listMissing: hasShipments };
  const shipments: Record<string, number> = {}, carriers: Record<string, number> = {}, collect: Record<string, number> = {}, pending: Record<string, number> = {};
  let other = 0;
  for (const s of item.shipmentList) {
    if (!s.origin || !s.kind) continue;
    if (!counts(set, shipmentChannel(s, byTracking))) {
      other++;
      continue;
    }
    shipments[s.origin] = (shipments[s.origin] ?? 0) + 1;
    carriers[s.kind] = (carriers[s.kind] ?? 0) + 1;
    if (s.kind === "UPS collect") collect[s.origin] = (collect[s.origin] ?? 0) + 1;
    if (s.kind === "UPS pending") pending[s.origin] = (pending[s.origin] ?? 0) + 1;
  }
  return { ...item, shipments, shipmentCarriers: carriers, collectShipments: collect, pendingShipments: pending, otherChannels: other, listMissing: false };
}
