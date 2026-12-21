import { prisma } from "@/lib/prisma";
import { getSetting, type ShippingRatesSettings } from "@/lib/settings";
import { errorMessage } from "@/lib/api";
import { includedChannels, packageChannel, counts } from "@/lib/shipping/channel-filter";
import { parseOrderSearch, type MangoOrderLine } from "@/lib/shipping/mango-orders-parse";
import { mergeItems } from "@/lib/shipping/order-items";
import type { ReportSummary } from "@/lib/shipping/report";
import type { Prisma } from "@prisma/client";

// After a cost report is processed: the orders whose items the export didn't carry are looked up on Mango's order
// search page (by SO number), so their boxes can still be tied to products. Warranty orders aren't in Mango.

const TIMEOUT_MS = 30_000;
/** At most this many orders are looked up per report, a few at a time. */
export const MAX_ORDER_LOOKUPS = 1000;
const CONCURRENCY = 4;

export type OrderSearchStats = { missing: number; looked: number; found: number; failed: number; error?: string };

export function orderSearchUrl(s: Pick<ShippingRatesSettings, "mangoOrders">, so: string) {
  const u = new URL(s.mangoOrders.url);
  u.searchParams.set("search", so);
  return u.toString();
}

/** One order's lines on Mango's search page. Throws with a readable reason. */
export async function fetchOrderSearch(s: Pick<ShippingRatesSettings, "mangoOrders">, so: string): Promise<MangoOrderLine[]> {
  let res: Response;
  try {
    res = await fetch(orderSearchUrl(s, so), { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "text/html" }, cache: "no-store" });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    throw new Error(e.name === "TimeoutError" ? `Mango didn't answer within ${TIMEOUT_MS / 1000}s` : `Couldn't connect to Mango (${e.cause?.code ?? e.message})`);
  }
  if (!res.ok) throw new Error(`Mango answered HTTP ${res.status} for order ${so}`);
  return parseOrderSearch(await res.text());
}

/** The order's items from its search lines: the lines for that SO number (all lines when none says which). */
export function itemsForOrder(lines: MangoOrderLine[], so: string) {
  const own = lines.filter((l) => l.so === so.toUpperCase());
  return mergeItems((own.length ? own : lines).flatMap((l) => l.items));
}

/**
 * Looks up the report's orders that have boxes but no items (not warranty ones; only the counted channels when the
 * channel filter is on), saves what Mango's search finds, and records the counts on the report's summary.
 */
export async function fillOrderItems(reportId: string, fetchLines: (so: string) => Promise<MangoOrderLine[]> = async (so) => fetchOrderSearch(await getSetting("shippingRates"), so)): Promise<OrderSearchStats | null> {
  const s = await getSetting("shippingRates");
  if (!s.mangoOrders.enabled) return null;
  const set = includedChannels(s.blend.channels);
  const [boxes, known] = await Promise.all([
    prisma.shippingPackage.findMany({ where: { reportId, orderRef: { not: null }, warranty: false }, select: { orderRef: true, channel: true } }),
    prisma.shippingOrderItem.findMany({ where: { reportId }, distinct: ["orderRef"], select: { orderRef: true } }),
  ]);
  const have = new Set(known.map((k) => k.orderRef));
  const missing = [...new Set(boxes.filter((b) => !have.has(b.orderRef!) && counts(set, packageChannel(b))).map((b) => b.orderRef!))];
  const todo = missing.slice(0, MAX_ORDER_LOOKUPS);
  const stats: OrderSearchStats = { missing: missing.length, looked: 0, found: 0, failed: 0 };
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const so = todo[next++];
      stats.looked++;
      try {
        const items = itemsForOrder(await fetchLines(so), so);
        if (!items.length) continue;
        await prisma.shippingOrderItem.createMany({ data: items.map((i) => ({ reportId, orderRef: so, partNumber: i.partNumber, qty: i.qty, source: "search" })), skipDuplicates: true });
        stats.found++;
      } catch (err) {
        stats.failed++;
        stats.error ??= errorMessage(err).slice(0, 300);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const report = await prisma.shippingReport.findUnique({ where: { id: reportId }, select: { summary: true } });
  if (report?.summary) await prisma.shippingReport.update({ where: { id: reportId }, data: { summary: { ...(report.summary as ReportSummary), orderSearch: stats } as unknown as Prisma.InputJsonValue } });
  return stats;
}
