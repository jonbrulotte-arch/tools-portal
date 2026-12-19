import { getSetting } from "@/lib/settings";
import { flushApiUsage } from "@/lib/shipping/api-usage";
import { prepareQuoteContext, quoteProductWith } from "@/lib/shipping/product-quote";
import { blendContext, blendFor, rateOf } from "@/lib/shipping/blended-view";
import { carrierAverages, type OptionRates } from "@/lib/packaging/option-rates-view";

// Prices one packaging option the way the Shipping Rates Generator prices a product: live (or simulated)
// quotes from every warehouse to every zone, then the blended cost per package from the cost report's mix.

/**
 * `partNumber`: the shipment's only part, so the blend uses that part's own warehouse and carrier mix; null for
 * several parts or sizes typed by hand (each warehouse's usual mix).
 */
export async function optionRates(input: { partNumber: string | null; weight: number; length: number; width: number; height: number }): Promise<OptionRates> {
  const s = await getSetting("shippingRates");
  const dims = { length: input.length, width: input.width, height: input.height };
  const ctx = await prepareQuoteContext(s);
  const { billable, rows } = await quoteProductWith(
    ctx,
    s,
    { partNumber: input.partNumber ?? "packaging option", weight: input.weight, dims, origins: s.origins.map((o) => o.code) },
    {},
    "packaging_option",
  ).finally(() => flushApiUsage());
  const blendCtx = await blendContext(input.partNumber ? [input.partNumber] : []);
  const blended = blendFor(blendCtx, input.partNumber, rows.map(rateOf), { ups: billable.ups, usps: billable.usps }, input.partNumber ? undefined : null, dims);
  return { mode: s.mode, origins: s.origins.map((o) => ({ code: o.code, name: o.name })), blended, averages: carrierAverages(rows), quotes: rows.length, failed: rows.filter((r) => r.error).length };
}
