import { prisma } from "@/lib/prisma";
import { flushApiUsage, type ApiSource } from "@/lib/shipping/api-usage";
import type { ShippingRatesSettings } from "@/lib/settings";
import { getQuoteWithRetry, type QuoteRequest, type ThrottleGate } from "@/lib/shipping/carriers";
import { loadQuotes } from "@/lib/shipping/analysis";
import { latestZipSuggestions, quoteZipsFor } from "@/lib/shipping/runner";
import { billable, quoteDiffPct, UPS_MAX_LB, USPS_MAX_LB, USPS_NONSTANDARD_DEFAULTS, uspsNonstandardFee, type Dims } from "@/lib/shipping/dims";
import { upsTier, ZONES } from "@/lib/shipping/weights";

// Quotes one product (real weight and size) from each chosen warehouse to every zone, for USPS
// Ground Advantage and UPS Ground (commercial and residential), and lines each price up with the
// rate chart (a quote run) at the product's billable weight. Uses the run's own destination ZIPs
// so both prices are for the same trip. Batches (the Products tab) load the context once and reuse it.

export type ProductQuoteInput = { partNumber: string; weight: number; dims: Dims | null; origins: string[]; runId?: string | null };
export type Service = QuoteRequest["service"];
export type ProductQuoteRow = {
  origin: string;
  zone: number;
  destZip: string;
  carrier: "UPS" | "USPS";
  service: Service;
  live: number | null;
  listAmount: number | null;
  negotiated: boolean | null;
  error: string | null;
  chart: number | null;
  chartWeight: number;
  diffPct: number | null;
  /** UPS only: the weight UPS billed at (its dimensional rules for the account), when it said. */
  billedWeight?: number | null;
};

export const PRODUCT_SERVICES: { carrier: "UPS" | "USPS"; service: Service }[] = [
  { carrier: "USPS", service: "GROUND_ADVANTAGE" },
  { carrier: "UPS", service: "GROUND_COM" },
  { carrier: "UPS", service: "GROUND_RES" },
];

/** The rate chart a product is compared with: a quote run, its destination ZIPs and its prices. */
export type QuoteContext = {
  run: { id: string; mode: string; createdAt: Date } | null;
  zips: Record<string, Record<string, string>>;
  chart: Map<string, number>;
};

export async function prepareQuoteContext(s: ShippingRatesSettings, runId?: string | null): Promise<QuoteContext> {
  const run = runId
    ? await prisma.shippingQuoteRun.findFirst({ where: { id: runId, status: "READY" } })
    : await prisma.shippingQuoteRun.findFirst({ where: { status: "READY" }, orderBy: { createdAt: "desc" } });
  const runZips = (run?.config as { quoteZips?: Record<string, Record<string, string>> } | null)?.quoteZips;
  const zips: Record<string, Record<string, string>> = runZips ?? quoteZipsFor(s, await latestZipSuggestions());
  const chartCells = run ? await loadQuotes(run.id) : [];
  const chart = new Map(chartCells.filter((c) => c.amount != null).map((c) => [[c.service, c.origin, c.zone, c.weight].join("|"), c.amount!]));
  return { run: run ? { id: run.id, mode: run.mode, createdAt: run.createdAt } : null, zips, chart };
}

/**
 * Quotes one product against a prepared context; `gate` paces calls across a whole batch.
 * UPS bills by the account's own dimensional rules, which can differ from the standard ÷139 (a contract divisor),
 * so its chart price is read at the weight UPS says it billed, and that weight is the product's UPS billable weight.
 */
export async function quoteProductWith(ctx: QuoteContext, s: ShippingRatesSettings, input: ProductQuoteInput, gate: ThrottleGate = {}, source: ApiSource = "product_quote") {
  const bySize = billable(input.weight, input.dims);
  // a live USPS quote includes the box's nonstandard fee; the chart doesn't, so Diff compares with chart + fee
  const uspsFee = uspsNonstandardFee(input.dims, { ...USPS_NONSTANDARD_DEFAULTS, ...s.blend.uspsNonstandard });
  const origins = s.origins.filter((o) => input.origins.includes(o.code));
  const jobs = origins.flatMap((o) => ZONES.flatMap((zone) => PRODUCT_SERVICES.map((sv) => ({ origin: o, zone, destZip: ctx.zips[o.code]?.[String(zone)] ?? "", ...sv }))));
  const chartAt = (service: Service, origin: string, zone: number, weight: number) => ctx.chart.get([service, origin, zone, weight].join("|")) ?? null;

  const rows: ProductQuoteRow[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const idx = next++;
      const j = jobs[idx];
      let chartWeight = j.carrier === "UPS" ? bySize.upsTier : bySize.uspsTier;
      const row: ProductQuoteRow = { origin: j.origin.code, zone: j.zone, destZip: j.destZip, carrier: j.carrier, service: j.service, live: null, listAmount: null, negotiated: null, error: null, chart: chartAt(j.service, j.origin.code, j.zone, chartWeight), chartWeight, diffPct: null };
      // UPS's limit is on the actual weight (its dimensional weight is whatever the account's rules make it); USPS's on the billable one
      if (j.carrier === "UPS" ? input.weight > UPS_MAX_LB : bySize.usps > USPS_MAX_LB) row.error = `Over the ${j.carrier} ${j.carrier === "UPS" ? UPS_MAX_LB : USPS_MAX_LB} lb limit`;
      else if (!j.destZip) row.error = "No destination ZIP for this zone";
      else {
        try {
          const r = await getQuoteWithRetry(s, s.mode, { carrier: j.carrier, service: j.service, origin: j.origin.code, originZip: j.origin.zip, destZip: j.destZip, zone: j.zone, weight: input.weight, dims: input.dims, source }, gate);
          row.live = r.amount;
          row.listAmount = r.listAmount ?? null;
          row.negotiated = r.negotiated ?? null;
          if (j.carrier === "UPS" && r.billedWeight) {
            row.billedWeight = r.billedWeight;
            chartWeight = upsTier(r.billedWeight);
            row.chartWeight = chartWeight;
            row.chart = chartAt(j.service, j.origin.code, j.zone, chartWeight);
          }
          row.diffPct = quoteDiffPct(r.amount, row.chart, j.carrier === "USPS" ? uspsFee.total : 0);
        } catch (err) {
          row.error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
        }
      }
      rows[idx] = row;
    }
  };
  await Promise.all(Array.from({ length: s.mode === "live" ? 4 : 16 }, worker));
  return { billable: billedBy(bySize, rows), rows, uspsFee };
}

/**
 * The product's billable weights: UPS's as UPS billed it (the most common weight it returned), else by the
 * standard size rule. `upsBySize` keeps the standard figure so a difference can be shown.
 */
export function billedBy(bySize: ReturnType<typeof billable>, rows: Pick<ProductQuoteRow, "billedWeight">[]) {
  const counts = new Map<number, number>();
  for (const r of rows) if (r.billedWeight) counts.set(r.billedWeight, (counts.get(r.billedWeight) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
  if (top == null) return { ...bySize, upsFrom: "size" as const, upsBySize: bySize.ups };
  const ups = upsTier(top);
  return { ...bySize, ups, upsTier: ups, upsFrom: "ups" as const, upsBySize: bySize.ups };
}

export type ProductBillable = ReturnType<typeof billedBy>;

export async function quoteProduct(s: ShippingRatesSettings, input: ProductQuoteInput) {
  const ctx = await prepareQuoteContext(s, input.runId);
  const { billable: b, rows, uspsFee } = await quoteProductWith(ctx, s, input).finally(() => flushApiUsage());
  return {
    mode: s.mode,
    run: ctx.run ? { id: ctx.run.id, mode: ctx.run.mode, createdAt: ctx.run.createdAt.toISOString() } : null,
    billable: b,
    rows,
    uspsFee,
  };
}

export type ProductQuoteResult = Awaited<ReturnType<typeof quoteProduct>> & { blended?: import("@/lib/shipping/blended-view").BlendDetail | null };
