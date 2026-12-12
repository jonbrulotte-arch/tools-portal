import { prisma } from "@/lib/prisma";
import { packageChannel } from "@/lib/shipping/channel-filter";

// The channels to choose from in Shipping Rates settings: every channel in the newest cost report (UPS reference 5, else
// Mango's Customer_Number) with its packages per carrier.

export type ChannelChoice = { name: string; usps: number; ups: number };
export type ChannelList = { report: { from: string | null; to: string | null } | null; channels: ChannelChoice[]; noChannel: number };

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
  return {
    report: report ? { from: report.dateFrom?.toISOString() ?? null, to: report.dateTo?.toISOString() ?? null } : null,
    channels: [...counts.values()].sort((a, b) => b.usps + b.ups - (a.usps + a.ups)),
    noChannel,
  };
}
