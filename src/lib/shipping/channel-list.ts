import { prisma } from "@/lib/prisma";
import { packageChannel } from "@/lib/shipping/channel-filter";
import type { ShipmentRecord } from "@/lib/shipping/mango-inventory-parse";

// The channels to choose from in Settings → Blended cost method → "Only count selected channels": every channel in the
// newest cost report (UPS reference 5, else the marketplace) with its packages per carrier, and the marketplace names
// Mango shows on products' orders (a product's own shipment not yet in a cost report is matched by those).

export type ChannelChoice = { name: string; usps: number; ups: number };
export type ChannelList = { report: { from: string | null; to: string | null } | null; channels: ChannelChoice[]; noChannel: number; mango: { name: string; shipments: number }[] };

export async function loadChannelList(): Promise<ChannelList> {
  const report = await prisma.shippingReport.findFirst({ where: { status: "READY" }, orderBy: { createdAt: "desc" }, select: { id: true, dateFrom: true, dateTo: true } });
  const counts = new Map<string, ChannelChoice>();
  let noChannel = 0;
  if (report) {
    const rows = await prisma.shippingPackage.groupBy({ by: ["channel", "marketplace", "carrier"], where: { reportId: report.id }, _count: { _all: true } });
    for (const r of rows) {
      const name = packageChannel(r);
      if (!name) {
        noChannel += r._count._all;
        continue;
      }
      const key = name.toLowerCase();
      const c = counts.get(key) ?? { name, usps: 0, ups: 0 };
      if (r.carrier === "USPS") c.usps += r._count._all;
      else c.ups += r._count._all;
      counts.set(key, c);
    }
  }
  const mango = new Map<string, { name: string; shipments: number }>();
  for (const inv of await prisma.productInventory.findMany({ select: { shipmentList: true } })) {
    for (const s of (inv.shipmentList ?? []) as unknown as ShipmentRecord[]) {
      if (!s.marketplace) continue;
      const key = s.marketplace.toLowerCase();
      const m = mango.get(key) ?? { name: s.marketplace, shipments: 0 };
      m.shipments++;
      mango.set(key, m);
    }
  }
  return {
    report: report ? { from: report.dateFrom?.toISOString() ?? null, to: report.dateTo?.toISOString() ?? null } : null,
    channels: [...counts.values()].sort((a, b) => b.usps + b.ups - (a.usps + a.ups)),
    noChannel,
    // Mango names that aren't already a cost report channel (case-insensitive)
    mango: [...mango.entries()].filter(([k]) => !counts.has(k)).map(([, m]) => m).sort((a, b) => b.shipments - a.shipments),
  };
}
