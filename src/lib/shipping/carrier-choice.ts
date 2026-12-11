import { bandIndex, WEIGHT_BANDS, type MixData } from "@/lib/shipping/blended-cost";
import { upsTier, uspsTier } from "@/lib/shipping/weights";

// The Carrier choice report: each prepaid package from the newest cost report, priced from the quote chart on the
// carrier it went with and on the other carrier, so the shipping team can see which orders (PO, SO, channel) went on
// the more expensive carrier, and by how much. The reality check's "carrier choice" figure is the same idea worked out from
// the weight-band and zone averages; this report prices each package at its own zone and weight.

export type ChoicePackage = {
  tracking: string;
  carrier: "UPS" | "USPS";
  service: string;
  origin: string;
  zone: number;
  actualWeight: number | null;
  billedWeight: number;
  cost: number;
  shippedAt: string | null;
  po: string | null;
  so: string | null;
  marketplace: string | null;
  channel: string | null;
  reference: string | null;
  shipRef: string | null;
  destCompany: string | null;
  destState: string | null;
  /** The USPS zone to the destination from USPS's zone chart, when the report had the destination ZIP. */
  uspsZone?: number | null;
  /** What the customer paid for expedited shipping, when over $0: they chose the service, so it's never flagged. */
  customerFreight?: number | null;
  /**
   * The USPS nonstandard fee for the package's box (its order's one product), when it has one. Mango's USPS cost and
   * the rate chart (no box) both leave it out, so it's added to a USPS package's cost and to every USPS quote.
   */
  uspsFee?: number | null;
};

export type ChoiceRow = ChoicePackage & {
  /** Weight band (index into WEIGHT_BANDS) of the package's actual weight, else its billed weight. */
  band: number;
  /** Quotes (with the UPS surcharge ratio) on each carrier; null when the chart has no price there. */
  upsQuote: number | null;
  uspsQuote: number | null;
  /** The carrier with the lower quote, when both are known. */
  cheaper: "UPS" | "USPS" | null;
  /** The quote on the carrier used minus the other carrier's, when that's more (else 0; null without both quotes). */
  extra: number | null;
  /** No marketplace order or customer PO in the cost report. */
  noOrderLink: boolean;
  /** The customer paid for expedited shipping: never counted as on the more expensive carrier (extra 0). */
  expedited: boolean;
};

type ChartCell = { service: string; origin: string; zone: number; weight: number; amount: number | null };

const round2 = (x: number) => Math.round(x * 100) / 100;

/** Pure: prices every package on both carriers from the quote chart. */
export function priceChoices(packages: ChoicePackage[], chart: ChartCell[], mix: Pick<MixData, "resShare" | "upsUplift" | "upsUpliftByBand">): ChoiceRow[] {
  const at = new Map(chart.map((c) => [`${c.service}|${c.origin}|${c.zone}|${c.weight}`, c.amount]));
  const price = (service: string, origin: string, zone: number, lb: number) => at.get(`${service}|${origin}|${zone}|${lb}`) ?? null;
  const uplift = (origin: string, lb: number) => 1 + (mix.upsUpliftByBand[origin]?.[bandIndex(lb)] ?? mix.upsUplift[origin] ?? 0);

  return packages.map((p) => {
    const lb = p.actualWeight ?? p.billedWeight;
    let upsQuote: number | null;
    if (p.carrier === "UPS") {
      // the service it went with (home or business), at the weight UPS billed
      const q = price(p.service, p.origin, p.zone, p.billedWeight);
      upsQuote = q == null ? null : q * uplift(p.origin, p.billedWeight);
    } else {
      // UPS wasn't used, so home or business isn't known: blend them by the warehouse's residential share
      const w = upsTier(lb);
      const res = price("GROUND_RES", p.origin, p.zone, w), com = price("GROUND_COM", p.origin, p.zone, w);
      const s = mix.resShare[p.origin] ?? 0.5;
      const blend = res != null && com != null ? s * res + (1 - s) * com : (res ?? com);
      upsQuote = blend == null ? null : blend * uplift(p.origin, w);
    }
    // USPS at the package's real USPS zone when known (USPS-zone quotes), else at its zone column's quote ZIP
    const uspsLb = p.carrier === "USPS" ? p.billedWeight : uspsTier(lb);
    const fee = p.uspsFee ?? 0;
    const chartUsps = (p.uspsZone != null ? price("GROUND_ADVANTAGE_UZ", p.origin, p.uspsZone, uspsLb) : null) ?? price("GROUND_ADVANTAGE", p.origin, p.zone, uspsLb);
    const uspsQuote = chartUsps == null ? null : chartUsps + fee;
    const both = upsQuote != null && uspsQuote != null;
    const expedited = (p.customerFreight ?? 0) > 0;
    const used = p.carrier === "UPS" ? upsQuote : uspsQuote, other = p.carrier === "UPS" ? uspsQuote : upsQuote;
    return {
      ...p,
      cost: p.carrier === "USPS" && fee > 0 ? round2(p.cost + fee) : p.cost,
      band: bandIndex(lb),
      upsQuote: upsQuote == null ? null : round2(upsQuote),
      uspsQuote: uspsQuote == null ? null : round2(uspsQuote),
      cheaper: both ? (uspsQuote! < upsQuote! ? "USPS" : upsQuote! < uspsQuote! ? "UPS" : null) : null,
      extra: both ? (expedited ? 0 : round2(Math.max(0, used! - other!))) : null,
      noOrderLink: !p.po && !p.marketplace,
      expedited,
    };
  });
}

export type ChoiceFilter = {
  origin?: string;
  carrier?: "UPS" | "USPS";
  band?: number;
  /** Channel (UPS reference 5) or marketplace, exactly. */
  channel?: string;
  noOrderLink?: boolean;
  /** Only packages at or under this billed weight (lb). */
  maxLb?: number;
  /** Search in PO, SO, tracking, references and company. */
  q?: string;
  /** Every package, not only those that went on the more expensive carrier. */
  all?: boolean;
};

export const channelOf = (r: Pick<ChoiceRow, "channel">) => r.channel || "(none)";
export { customerLabel } from "@/lib/shipping/channel-filter";

export function filterChoices(rows: ChoiceRow[], f: ChoiceFilter): ChoiceRow[] {
  const q = f.q?.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (f.all || (r.extra ?? 0) > 0) &&
      (!f.origin || r.origin === f.origin) &&
      (!f.carrier || r.carrier === f.carrier) &&
      (f.band == null || r.band === f.band) &&
      (!f.channel || channelOf(r) === f.channel) &&
      (!f.noOrderLink || r.noOrderLink) &&
      (f.maxLb == null || r.billedWeight <= f.maxLb) &&
      (!q || [r.po, r.so, r.tracking, r.reference, r.shipRef, r.destCompany, r.marketplace, r.channel].some((v) => v?.toLowerCase().includes(q))),
  );
}

export type ChoiceTotals = { packages: number; paid: number; extra: number; moreExpensive: number; unpriced: number; expedited: number };
export type ChoiceGroup = ChoiceTotals & { key: string; label: string };

function totals(rows: ChoiceRow[]): ChoiceTotals {
  let paid = 0, extra = 0, moreExpensive = 0, unpriced = 0, expedited = 0;
  for (const r of rows) {
    paid += r.cost;
    if (r.expedited) expedited++;
    if (r.extra == null) unpriced++;
    else if (r.extra > 0) {
      extra += r.extra;
      moreExpensive++;
    }
  }
  return { packages: rows.length, paid: round2(paid), extra: round2(extra), moreExpensive, unpriced, expedited };
}

function groupBy(rows: ChoiceRow[], key: (r: ChoiceRow) => string, label: (k: string) => string = (k) => k): ChoiceGroup[] {
  const m = new Map<string, ChoiceRow[]>();
  for (const r of rows) {
    const k = key(r);
    const list = m.get(k) ?? [];
    list.push(r);
    m.set(k, list);
  }
  return [...m.entries()].map(([k, list]) => ({ key: k, label: label(k), ...totals(list) })).sort((a, b) => b.extra - a.extra || b.packages - a.packages);
}

/** Totals for the filtered packages, and the same split by carrier, warehouse, weight band and channel. */
export function summarizeChoices(rows: ChoiceRow[], originName: (code: string) => string = (c) => c) {
  return {
    totals: totals(rows),
    byCarrier: groupBy(rows, (r) => r.carrier),
    byOrigin: groupBy(rows, (r) => r.origin, originName),
    byBand: groupBy(rows, (r) => String(r.band), (k) => WEIGHT_BANDS[Number(k)]?.label ?? k).sort((a, b) => Number(a.key) - Number(b.key)),
    byChannel: groupBy(rows, channelOf),
  };
}
export type ChoiceSummary = ReturnType<typeof summarizeChoices>;

/**
 * The USPS nonstandard fee per package (by tracking number): a package whose order holds one product with a known box
 * gets that box's fee. Orders with several products are left out (which box went in which package isn't known);
 * `mixed` counts their packages that hold a product with a fee.
 */
export function packageUspsFees(
  packages: { tracking: string; orderRef: string | null }[],
  orderParts: Map<string, Set<string>>,
  feeOf: (partNumber: string) => number,
): { fees: Map<string, number>; mixed: number } {
  const fees = new Map<string, number>();
  let mixed = 0;
  for (const p of packages) {
    const parts = p.orderRef ? orderParts.get(p.orderRef) : undefined;
    if (!parts?.size) continue;
    if (parts.size > 1) {
      if ([...parts].some((x) => feeOf(x) > 0)) mixed++;
      continue;
    }
    const fee = feeOf([...parts][0]);
    if (fee > 0) fees.set(p.tracking, fee);
  }
  return { fees, mixed };
}
