// The Configurator's "Carrier & blended rate" per packaging option: what the browser shows and how it queues
// the live quotes. Pure (no database, no network), shared by the route, the cards and the tests.

import type { BlendDetail } from "@/lib/shipping/blended-view";

export type OptionPackage = { weight: number; length: number; width: number; height: number };

/** One option's prices: the blended cost (null without a processed cost report) and each carrier's average. */
export type OptionRates = {
  /** The Shipping Rates Generator's mode: "live" quotes or "simulated". */
  mode: "live" | "simulated";
  /** The Shipping Rates warehouses (code and name), for the blend's split and details. */
  origins: { code: string; name: string }[];
  blended: BlendDetail | null;
  /** Plain averages of the quotes across warehouses and zones (USPS Ground Advantage; UPS Ground home and business). */
  averages: { usps: number | null; ups: number | null };
  quotes: number;
  failed: number;
};

/** Options with the same package (size and weight, to the hundredth) are quoted once. */
export function packageKey(p: OptionPackage): string {
  const r = (n: number) => Math.round(n * 100) / 100;
  const [a, b, c] = [p.length, p.width, p.height].map(r).sort((x, y) => y - x);
  return `${a}x${b}x${c}@${r(p.weight)}`;
}

/** The cost an option is compared on: its blended cost, else the cheaper carrier average. */
export function compareCost(r: OptionRates | null | undefined): number | null {
  if (!r) return null;
  if (r.blended?.cost != null) return r.blended.cost;
  const both = [r.averages.usps, r.averages.ups].filter((v): v is number => v != null);
  return both.length ? Math.min(...both) : null;
}

/** The option that's cheapest to ship, once every option has rates (null while any is missing, or for a single option). */
export function cheapestOption(keys: string[], rates: Record<string, OptionRates | null | undefined>): string | null {
  if (keys.length < 2) return null;
  let best: { key: string; cost: number } | null = null;
  for (const k of keys) {
    const cost = compareCost(rates[k]);
    if (cost == null) {
      if (rates[k] === undefined) return null; // still waiting
      continue;
    }
    if (!best || cost < best.cost) best = { key: k, cost };
  }
  return best?.key ?? null;
}

/** Averages of each carrier's priced quotes (null when it has none). */
export function carrierAverages(rows: { carrier: "UPS" | "USPS"; live: number | null; error: string | null }[]): OptionRates["averages"] {
  const avg = (c: "UPS" | "USPS") => {
    const v = rows.filter((r) => r.carrier === c && r.live != null && !r.error).map((r) => r.live!);
    return v.length ? Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 100) / 100 : null;
  };
  return { usps: avg("USPS"), ups: avg("UPS") };
}
