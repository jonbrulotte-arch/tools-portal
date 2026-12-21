import { prisma } from "@/lib/prisma";
import type { ShipmentRecord } from "@/lib/shipping/mango-inventory-parse";
import type { ItemInventory } from "@/lib/shipping/mango-inventory";

// A product's own shipments: every box of every cost-report order that has the product (the export's items, else
// Mango's order search), plus, from Mango's inventory page, the shipments too new to be in the cost report and the
// collect/third-party ones (the report keeps only what we paid for).

/** The newest processed cost report's period, or null when there's none. */
export type ReportPeriod = { id: string; from: Date | null; to: Date | null };

export async function newestReport(): Promise<ReportPeriod | null> {
  const r = await prisma.shippingReport.findFirst({ where: { status: "READY" }, orderBy: { createdAt: "desc" }, select: { id: true, dateFrom: true, dateTo: true } });
  return r ? { id: r.id, from: r.dateFrom, to: r.dateTo } : null;
}

/** Whether the report has order items at all (reports imported before they were read have none). */
export async function reportHasOrderItems(reportId: string) {
  return (await prisma.shippingOrderItem.count({ where: { reportId } })) > 0;
}

const day = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : null);

/** "Aug 30 – Dec 1, 2026": a period for labels. */
export function periodLabel(from: Date | null, to: Date | null): string | null {
  if (!from || !to) return null;
  const f = (d: Date, year: boolean) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
  return `${f(from, from.getUTCFullYear() !== to.getUTCFullYear())} – ${f(to, true)}`;
}

/** Each part's shipments in the report: one per box of each order that has the part. */
export async function reportShipments(parts: string[], reportId: string): Promise<Map<string, ShipmentRecord[]>> {
  const out = new Map<string, ShipmentRecord[]>();
  if (!parts.length) return out;
  const items = await prisma.shippingOrderItem.findMany({ where: { reportId, partNumber: { in: parts } }, select: { orderRef: true, partNumber: true, qty: true, source: true } });
  if (!items.length) return out;
  const refs = [...new Set(items.map((i) => i.orderRef))];
  const [boxes, others] = await Promise.all([
    prisma.shippingPackage.findMany({
      where: { reportId, orderRef: { in: refs } },
      orderBy: [{ shippedAt: "desc" }, { tracking: "asc" }],
      select: { tracking: true, orderRef: true, carrier: true, origin: true, shippedAt: true, marketplace: true, po: true, channel: true },
    }),
    prisma.shippingOrderItem.findMany({ where: { reportId, orderRef: { in: refs } }, select: { orderRef: true, partNumber: true } }),
  ]);
  const byOrder = new Map<string, typeof boxes>();
  for (const b of boxes) byOrder.set(b.orderRef!, [...(byOrder.get(b.orderRef!) ?? []), b]);
  const partsOf = new Map<string, string[]>();
  for (const o of others) partsOf.set(o.orderRef, [...(partsOf.get(o.orderRef) ?? []), o.partNumber]);
  for (const i of items) {
    const list = out.get(i.partNumber) ?? [];
    for (const b of byOrder.get(i.orderRef) ?? []) {
      list.push({
        tracking: b.tracking,
        orderDate: null,
        shipDate: day(b.shippedAt),
        marketplace: b.marketplace,
        po: b.po,
        so: i.orderRef,
        qty: i.qty,
        otherItems: (partsOf.get(i.orderRef) ?? []).filter((p) => p !== i.partNumber),
        carrier: b.carrier,
        origin: b.origin,
        kind: b.carrier === "USPS" ? "USPS" : "UPS",
        source: i.source === "search" ? "search" : "report",
        channel: b.channel,
      });
    }
    out.set(i.partNumber, list);
  }
  for (const l of out.values()) l.sort((a, b) => (b.shipDate ?? "").localeCompare(a.shipDate ?? ""));
  return out;
}

/**
 * Pure: the report's shipments, plus the inventory page's that the report can't have: collect/third-party ones (the
 * report keeps only what we paid for) and ones shipped after the report ends. A tracking number in the report is
 * never counted twice.
 */
export function mergeShipments(fromReport: ShipmentRecord[], fromInventory: ShipmentRecord[], reportTo: Date | null, inReport: Set<string>): ShipmentRecord[] {
  const seen = new Set(fromReport.map((s) => s.tracking.toUpperCase()));
  const end = day(reportTo);
  const extra = fromInventory.filter((s) => {
    const t = s.tracking.toUpperCase();
    if (seen.has(t) || inReport.has(t)) return false;
    seen.add(t);
    if (s.kind === "UPS collect") return true;
    const d = s.shipDate?.slice(0, 10) ?? s.orderDate?.slice(0, 10) ?? null;
    return !end || !d || d > end;
  });
  return [...fromReport, ...extra.map((s) => ({ ...s, source: "inventory" as const }))];
}

/**
 * Products' inventory with their shipment list built from the newest cost report's orders (when it has order items):
 * the list the channel filter and the counts then use. Products with no shipments in the report keep the inventory
 * page's list. Parts with report shipments but no inventory row get one (no stock known).
 */
export async function withReportShipments(items: ItemInventory[], parts: string[] = []): Promise<{ items: ItemInventory[]; period: string | null }> {
  const report = await newestReport();
  if (!report || !(await reportHasOrderItems(report.id))) return { items, period: null };
  const all = [...new Set([...items.map((i) => i.partNumber), ...parts])];
  const byPart = await reportShipments(all, report.id);
  const invTrackings = [...new Set(items.flatMap((i) => (i.shipmentList ?? []).map((s) => s.tracking.toUpperCase())))];
  const inReport = new Set<string>();
  for (let i = 0; i < invTrackings.length; i += 5000) {
    const rows = await prisma.shippingPackage.findMany({ where: { reportId: report.id, tracking: { in: invTrackings.slice(i, i + 5000) } }, select: { tracking: true } });
    for (const r of rows) inReport.add(r.tracking.toUpperCase());
  }
  const period = periodLabel(report.from, report.to);
  const have = new Map(items.map((i) => [i.partNumber, i]));
  for (const p of all) if (!have.has(p) && byPart.has(p)) have.set(p, emptyItem(p, report.to));
  return {
    period,
    items: [...have.values()].map((i) => {
      const own = byPart.get(i.partNumber);
      if (!own?.length) return i;
      return { ...i, shipmentList: mergeShipments(own, i.shipmentList ?? [], report.to, inReport), fromReport: true, shipmentPeriod: period, fetchedAt: i.fetchedAt ?? report.to?.toISOString() ?? new Date().toISOString() };
    }),
  };
}

const emptyItem = (partNumber: string, at: Date | null): ItemInventory => ({
  partNumber,
  description: null,
  stock: {},
  shipments: {},
  shipmentCarriers: {},
  collectShipments: {},
  pendingShipments: {},
  shipmentList: [],
  otherShipments: 0,
  unitsLastMonth: null,
  snapshotAt: null,
  fetchedAt: at?.toISOString() ?? null,
  error: null,
});
