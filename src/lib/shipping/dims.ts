import { upsTier, uspsTier } from "@/lib/shipping/weights";

// Billable weight from package size. Carriers charge the greater of actual and dimensional weight.
// UPS Ground (daily rates): L×W×H ÷ 139, each side rounded to the nearest inch, then up to the next pound.
// USPS Ground Advantage: only parcels over 1 cubic foot (1,728 in³), L×W×H ÷ 166, up to the next pound.

export type Dims = { length: number; width: number; height: number };

/** USPS nonstandard fee amounts (dollars) used until Settings say otherwise. */
export const USPS_NONSTANDARD_DEFAULTS = { enabled: true, length22: 4.5, length30: 10, volume: 21 };

export const UPS_DIM_DIVISOR = 139;
export const USPS_DIM_DIVISOR = 166;
export const USPS_DIM_MIN_CUBIC_IN = 1728;
export const USPS_MAX_LB = 70;
export const UPS_MAX_LB = 150;

const cubic = (d: Dims) => Math.round(d.length) * Math.round(d.width) * Math.round(d.height);

export function upsDimWeight(d: Dims | null): number | null {
  return d ? Math.ceil(cubic(d) / UPS_DIM_DIVISOR) : null;
}

export function uspsDimWeight(d: Dims | null): number | null {
  if (!d || cubic(d) <= USPS_DIM_MIN_CUBIC_IN) return null;
  return Math.ceil(cubic(d) / USPS_DIM_DIVISOR);
}

/** Billable weight in lb and the rate-chart tier it falls in, per carrier. */
export function billable(weight: number, d: Dims | null) {
  const upsDim = upsDimWeight(d);
  const uspsDim = uspsDimWeight(d);
  const ups = Math.max(upsTier(weight), upsDim ?? 0);
  const usps = uspsDim != null && uspsDim > weight ? uspsDim : weight;
  return { ups, usps, upsDim, uspsDim, upsTier: upsTier(ups), uspsTier: uspsTier(usps) };
}

/** USPS Ground Advantage nonstandard thresholds: longest side (in.) and volume (in³, 2 cubic feet). */
export const USPS_NONSTANDARD_LENGTH_IN = 22;
export const USPS_NONSTANDARD_LONG_IN = 30;
export const USPS_NONSTANDARD_VOLUME_CUBIC_IN = 3456;

export type UspsFeeKind = "length22" | "length30" | "volume";
export type UspsFee = { total: number; parts: { kind: UspsFeeKind; amount: number }[]; longest: number | null; volume: number | null };

/**
 * USPS Ground Advantage nonstandard fees from a package's size: one length fee (longest side over 22" up to 30", or
 * over 30") plus a volume fee over 2 cubic feet. Exact sides, not rounded. Off or no size gives none.
 */
export function uspsNonstandardFee(d: Dims | null | undefined, cfg: { enabled: boolean; length22: number; length30: number; volume: number } | null | undefined): UspsFee {
  if (!d || !(d.length > 0 && d.width > 0 && d.height > 0)) return { total: 0, parts: [], longest: null, volume: null };
  const longest = Math.max(d.length, d.width, d.height);
  const volume = Math.round(d.length * d.width * d.height * 100) / 100;
  if (!cfg?.enabled) return { total: 0, parts: [], longest, volume };
  const parts: UspsFee["parts"] = [];
  if (longest > USPS_NONSTANDARD_LONG_IN) parts.push({ kind: "length30", amount: cfg.length30 });
  else if (longest > USPS_NONSTANDARD_LENGTH_IN) parts.push({ kind: "length22", amount: cfg.length22 });
  if (volume > USPS_NONSTANDARD_VOLUME_CUBIC_IN) parts.push({ kind: "volume", amount: cfg.volume });
  const kept = parts.filter((p) => p.amount > 0);
  return { total: Math.round(kept.reduce((a, p) => a + p.amount, 0) * 100) / 100, parts: kept, longest, volume };
}

type Num = { toString(): string } | number | null | undefined;
/** A stored item's box (Prisma decimals), or null when a side is missing. */
export function storedDims(i: { length: Num; width: Num; height: Num }): Dims | null {
  if (i.length == null || i.width == null || i.height == null) return null;
  return { length: Number(i.length), width: Number(i.width), height: Number(i.height) };
}

/**
 * How far a live quote is from the rate chart, in %. A live USPS quote includes the box's nonstandard fee and the
 * chart (no box) doesn't, so for USPS pass the fee and the quote is compared with the chart plus it.
 */
export function quoteDiffPct(live: number | null | undefined, chart: number | null | undefined, fee = 0): number | null {
  if (live == null || chart == null || !(chart > 0)) return null;
  const base = chart + fee;
  return Math.round(((live - base) / base) * 1000) / 10;
}

/** Why a box pays the USPS nonstandard fee, e.g. 'longest side 38" is over 30"'. */
export function uspsFeeReason(f: UspsFee): string {
  return f.parts
    .map((p) => (p.kind === "volume" ? `${Math.round(f.volume ?? 0).toLocaleString()} in³ is over 2 cubic feet` : `longest side ${f.longest}" is over ${p.kind === "length30" ? 30 : 22}"`))
    .join(", ");
}
