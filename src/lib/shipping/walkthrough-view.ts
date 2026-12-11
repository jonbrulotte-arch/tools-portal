import { prisma } from "@/lib/prisma";
import type { ShippingRatesSettings } from "@/lib/settings";
import type { SalsifyProduct } from "@/lib/salsify";
import { loadMix } from "@/lib/shipping/blended-cost";
import { blendFor, rateOf, withChannelFilter } from "@/lib/shipping/blended-view";
import { refreshItemInventory } from "@/lib/shipping/mango-inventory";
import { quoteProduct } from "@/lib/shipping/product-quote";
import { latestZipSuggestions } from "@/lib/shipping/runner";
import { buildWalkthrough, zipSourcesFor, type Walkthrough } from "@/lib/shipping/walkthrough";

/**
 * Quotes a Salsify product live from every warehouse and works out its blended cost exactly as the Product quote tab
 * does (same quotes, Mango read, channel filter and blend), then explains it step by step.
 */
export async function runWalkthrough(s: ShippingRatesSettings, product: SalsifyProduct & { weight: number }, runId?: string | null): Promise<{ walkthrough: Walkthrough; failed: number; quotes: number; runId: string | null }> {
  const dims = product.length && product.width && product.height ? { length: product.length, width: product.width, height: product.height } : null;
  const part = product.partNumber;
  const [result, inventory, mix, sug] = await Promise.all([
    quoteProduct(s, { partNumber: part, weight: product.weight, dims, origins: s.origins.map((o) => o.code), runId }),
    refreshItemInventory(s, part),
    loadMix(),
    latestZipSuggestions(),
  ]);
  const filtered = (await withChannelFilter(inventory ? [inventory] : [], s.blend, [part]))[0] ?? null;
  const blend = blendFor({ mix, origins: s.origins, inventory: new Map() }, part, result.rows.map(rateOf), { ups: result.billable.ups, usps: result.billable.usps }, filtered, dims);

  // why each destination ZIP: the run's own ZIPs (when it kept them), Settings, or the cost report's suggestion
  const run = result.run ? await prisma.shippingQuoteRun.findUnique({ where: { id: result.run.id }, select: { config: true } }) : null;
  const fromRun = !!(run?.config as { quoteZips?: unknown } | null)?.quoteZips;
  const zips: Record<string, Record<string, string>> = {};
  for (const r of result.rows) (zips[r.origin] ??= {})[String(r.zone)] = r.destZip;

  const walkthrough = buildWalkthrough({
    partNumber: part,
    product: { name: product.name, weight: product.weight, dims, source: product.source, fromFallback: product.fromFallback },
    quote: { mode: result.mode, run: result.run, billable: result.billable, rows: result.rows, uspsFee: result.uspsFee },
    blend,
    mix,
    inventory: filtered,
    origins: s.origins,
    zipSources: zipSourcesFor(s.origins, zips, s.quoteZips, sug.fromReport, fromRun),
    quotedAt: new Date().toISOString(),
  });
  return { walkthrough, failed: result.rows.filter((r) => r.error).length, quotes: result.rows.length, runId: result.run?.id ?? null };
}
