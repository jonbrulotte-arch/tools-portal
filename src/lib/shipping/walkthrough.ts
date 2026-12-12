import {
  bandIndex,
  cellCost,
  MAX_UPS_UPLIFT,
  MIN_BAND_MIX_SHIPMENTS,
  MIN_ORIGIN_SHIPMENTS_FOR_RES_SHARE,
  MIN_OWN_SHIPMENTS,
  NO_UPS_SURCHARGE_FROM_LB,
  WEIGHT_BANDS,
  type MixData,
} from "@/lib/shipping/blended-cost";
import { carrierCounts, pendingAsOurs } from "@/lib/shipping/carrier-labels";
import { expeditedMethod } from "@/lib/shipping/channel-filter";
import {
  UPS_DIM_DIVISOR,
  USPS_DIM_DIVISOR,
  USPS_DIM_MIN_CUBIC_IN,
  USPS_NONSTANDARD_DEFAULTS,
  USPS_NONSTANDARD_LENGTH_IN,
  USPS_NONSTANDARD_LONG_IN,
  USPS_NONSTANDARD_VOLUME_CUBIC_IN,
  uspsFeeReason,
  uspsNonstandardFee,
  type Dims,
  type UspsFee,
} from "@/lib/shipping/dims";
import type { ItemInventory } from "@/lib/shipping/mango-inventory";
import type { ProductBillable, ProductQuoteRow } from "@/lib/shipping/product-quote";
import type { UpsChargeTotals } from "@/lib/shipping/report";
import type { BlendDetail } from "@/lib/shipping/blended-view";
import { upsTier, weightLabel, ZONES } from "@/lib/shipping/weights";

// SKU walk-through: the blended cost for one product, step by step, in plain language. Pure: it takes what the
// quote route already worked out (Salsify product, live quotes, the blend and its inputs) and explains it. Every
// figure is formatted here, so the page only lays the steps out. The cell table is recomputed with the same
// `cellCost` the blend uses and checked against the blend's own cells, so the walk-through can't drift from it.

export type Figure = { label: string; value: string; note?: string; help?: string | null };
/** `columnHelp`: a plain-language explanation per column (same order as `columns`), shown behind an ⓘ on the header. */
export type StepTable = { title?: string; columns: string[]; columnHelp?: (string | null)[]; rows: string[][]; note?: string; highlight?: number[] };
/** A rule in the order it's tried: "used" is the one that decided, "skipped" ones didn't apply, "later" weren't reached. */
export type Rule = { text: string; state: "used" | "skipped" | "later"; note?: string; help?: string | null };
export type WalkStep = {
  id: string;
  n: number;
  title: string;
  /** What the step is for, behind an ⓘ next to its title. */
  help?: string | null;
  /** One-sentence answer for the step. */
  summary: string;
  /** Plain-language reasoning, one paragraph per entry. */
  why: string[];
  figures?: Figure[];
  rules?: Rule[];
  formula?: string[];
  tables?: StepTable[];
  result?: string;
  warnings?: string[];
};
export type Walkthrough = {
  partNumber: string;
  name: string | null;
  mode: string;
  quotedAt: string;
  cost: string | null;
  headline: string;
  steps: WalkStep[];
};

export type ZipSource = "settings" | "report" | "distance" | "run" | "none";
export type WalkthroughInput = {
  partNumber: string;
  product: { name: string | null; weight: number; dims: Dims | null; source: "primary" | "fallback" | "mixed" | null; fromFallback: string[] };
  quote: { mode: string; run: { id: string; mode: string; createdAt: string } | null; billable: ProductBillable; rows: ProductQuoteRow[]; uspsFee: UspsFee };
  blend: BlendDetail | null;
  mix: MixData | null;
  inventory: ItemInventory | null;
  origins: { code: string; name: string; zip: string }[];
  zipSources: Record<string, Record<string, ZipSource>>;
  /** How the cost report's packages got their zones (counts only), and the USPS zone of each quote ZIP. */
  zoneEvidence?: ZoneEvidence | null;
  quotedAt: string;
};

/**
 * The cost report's zone working, as counts: packages per warehouse, zone column, carrier and how the zone was found
 * (UPS: the invoice; USPS: placed by ZIP prefix, city, distance, USPS's chart or state), and USPS labels per zone
 * column and real USPS zone (USPS zone chart). `quoteZipUspsZone`: USPS's zone to each quote ZIP.
 */
export type ZoneEvidence = {
  placed: { origin: string; zone: number; carrier: string; source: string; count: number }[];
  uspsReal: { origin: string; zone: number; uspsZone: number | null; count: number }[];
  uspsZones: { zoned: number; noZip: number; chart: string | null; hasZipColumn: boolean } | null;
  chart: { loaded: boolean; effectiveDate: string | null };
  quoteZipUspsZone: Record<string, Record<string, number | null>>;
};

/** How a USPS label is put in a (UPS) zone column, in the order the cost report tries them. */
export const USPS_PLACEMENT: { source: string; label: string; column: string }[] = [
  { source: "ups-zip3", label: "Same 3-digit destination ZIP prefix as our UPS packages from that warehouse (UPS's zone for that prefix)", column: "By ZIP prefix" },
  { source: "ups-city", label: "Same destination city as our UPS packages from that warehouse", column: "By city" },
  { source: "distance", label: "Estimated from the distance to the city, using zone boundaries learned from our UPS invoices", column: "By distance" },
  { source: "usps-chart", label: "USPS's own zone from the USPS zone chart (no UPS match)", column: "By USPS chart" },
  { source: "distance-state", label: "Estimated from the destination state only", column: "By state" },
];

const money = (n: number | null | undefined) => (n == null ? "—" : `$${n.toFixed(2)}`);
const pct = (x: number | null | undefined, digits = 1) => (x == null ? "—" : `${(x * 100).toFixed(digits)}%`);
const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const round2 = (n: number) => Math.round(n * 100) / 100;
const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().slice(0, 10) : "");

export function buildWalkthrough(input: WalkthroughInput): Walkthrough {
  const { product, quote, blend: b, mix } = input;
  const name = (code: string) => input.origins.find((o) => o.code === code)?.name ?? code;
  const steps: WalkStep[] = [];
  const add = (s: Omit<WalkStep, "n">) => steps.push({ ...s, n: steps.length + 1 });
  const bill = quote.billable;
  const carrierLb = bill.usps ?? bill.ups;
  const upsLb = bill.ups ?? bill.usps;
  const carrierBand = bandIndex(carrierLb);
  const upsBand = bandIndex(upsLb);
  const row = (origin: string, zone: number, service: string) => quote.rows.find((r) => r.origin === origin && r.zone === zone && r.service === service) ?? null;
  const used = (r: ProductQuoteRow | null) => (r ? (r.live ?? r.chart) : null);
  const fromChart = (r: ProductQuoteRow | null) => !!r && r.live == null && r.chart != null;
  const feeCfg = { ...USPS_NONSTANDARD_DEFAULTS, ...mix?.blend.uspsNonstandard };
  const fee = quote.uspsFee;

  // 1. The product
  const d = product.dims;
  add({
    id: "product",
    title: "The product: weight and box size",
    summary: `${input.partNumber} ships at ${num(product.weight)} lb in a ${d ? `${num(d.length)} × ${num(d.width)} × ${num(d.height)} in.` : "box of unknown size"} box.`,
    why: [
      "Everything starts from two facts about the product as it's shipped: how much the packed box weighs and how big it is. Both come from Salsify.",
      product.source === "fallback"
        ? "Salsify has no complete shipping weight and size for this part, so its UPC (fallback) fields were used instead. Those describe the retail package, not the shipping box, so check them: a wrong box size changes every step below."
        : product.source === "mixed"
          ? `Some shipping fields are empty in Salsify, so ${product.fromFallback.join(", ")} came from the UPC (fallback) fields. Check those values: a wrong size changes every step below.`
          : "The values come from the main shipping fields in Salsify.",
      ...(d ? [] : ["With no box size, the carriers can only price by weight, so oversize charges and dimensional weight can't be seen. The cost below may be too low for a bulky box."]),
    ],
    figures: [
      { label: "Part number", value: input.partNumber },
      ...(product.name ? [{ label: "Name", value: product.name }] : []),
      { label: "Shipping weight", value: `${num(product.weight)} lb` },
      { label: "Box (L × W × H)", value: d ? `${num(d.length)} × ${num(d.width)} × ${num(d.height)} in.` : "Not in Salsify" },
      { label: "Source", value: product.source === "fallback" ? "UPC (fallback) fields" : product.source === "mixed" ? "Shipping fields, some from UPC fields" : "Shipping fields" },
    ],
  });

  // 2. Billable weight
  const sides = d ? [d.length, d.width, d.height].map(Math.round) : null;
  const cubic = sides ? sides[0] * sides[1] * sides[2] : null;
  const exactCubic = d ? round2(d.length * d.width * d.height) : null;
  const upsActualTier = upsTier(product.weight);
  const uspsDim = cubic != null && cubic > USPS_DIM_MIN_CUBIC_IN ? Math.ceil(cubic / USPS_DIM_DIVISOR) : null;
  const sameBand = carrierBand === upsBand;
  add({
    id: "billable",
    title: "Billable weight on each carrier",
    summary: `UPS bills it as ${weightLabel(bill.upsTier)}; USPS bills it as ${weightLabel(bill.uspsTier)}.`,
    why: [
      "Carriers charge for the bigger of two weights: what the box really weighs, or its \"dimensional weight\" (how much room it takes up in the truck). Each carrier has its own rule.",
      `UPS rounds each side to the nearest inch, multiplies them, divides by ${UPS_DIM_DIVISOR} and rounds up to a whole pound. The real weight is also rounded up to a whole pound (at least 1 lb). UPS bills whichever is bigger.`,
      `USPS only uses dimensional weight for boxes over 1 cubic foot (${num(USPS_DIM_MIN_CUBIC_IN)} cubic inches); then it divides by ${USPS_DIM_DIVISOR}. Smaller boxes are billed on real weight alone, in ounce steps up to 1 lb (4, 8, 12, 15.99 oz) and whole pounds after that.`,
      ...(bill.upsFrom === "ups"
        ? [
            bill.ups === bill.upsBySize
              ? `UPS's own quotes said they billed ${weightLabel(bill.ups)}, which matches the standard rule.`
              : `UPS's own quotes said they billed ${weightLabel(bill.ups)}, not the ${weightLabel(bill.upsBySize)} the standard rule gives. Our UPS account can have its own dimensional rules, so what UPS says wins.`,
          ]
        : ["UPS didn't say what weight it billed (no live UPS quote), so the standard rule is used."]),
      `These weights also pick the weight bands used further down: the carrier split (Step 10) uses the USPS weight (${weightLabel(bill.uspsTier)} → "${WEIGHT_BANDS[carrierBand].label}") because it's closest to the real package, and the UPS surcharge ratio (Step 11) uses the UPS weight (${weightLabel(bill.upsTier)} → "${WEIGHT_BANDS[upsBand].label}") because that's the weight UPS charges at.${sameBand ? "" : " Here they fall in different bands."}`,
    ],
    formula: [
      ...(sides && cubic != null
        ? [
            `UPS dimensional weight = ${sides.join(" × ")} = ${num(cubic)} in³ ÷ ${UPS_DIM_DIVISOR} = ${num(round2(cubic / UPS_DIM_DIVISOR))} → rounded up ${num(Math.ceil(cubic / UPS_DIM_DIVISOR))} lb`,
            `UPS billable (standard rule) = bigger of ${num(upsActualTier)} lb (real weight, rounded up) and ${num(Math.ceil(cubic / UPS_DIM_DIVISOR))} lb = ${num(bill.upsBySize)} lb`,
            cubic > USPS_DIM_MIN_CUBIC_IN
              ? `USPS dimensional weight = ${num(cubic)} in³ ÷ ${USPS_DIM_DIVISOR} = ${num(round2(cubic / USPS_DIM_DIVISOR))} → rounded up ${num(uspsDim!)} lb; billable = bigger of that and ${num(product.weight)} lb = ${num(bill.usps)} lb`
              : `USPS: ${num(cubic)} in³ is not over ${num(USPS_DIM_MIN_CUBIC_IN)} in³, so no dimensional weight; billable = ${num(product.weight)} lb`,
          ]
        : [`No box size: UPS billable = ${num(upsActualTier)} lb (real weight rounded up), USPS billable = ${num(product.weight)} lb`]),
      `Rate-chart weight step: UPS ${weightLabel(bill.upsTier)}, USPS ${weightLabel(bill.uspsTier)}`,
    ],
    figures: [
      { label: "UPS billable", value: weightLabel(bill.upsTier), note: bill.upsFrom === "ups" ? "as UPS billed it" : "standard rule" },
      { label: "USPS billable", value: weightLabel(bill.uspsTier) },
      { label: "Band for the carrier split", value: WEIGHT_BANDS[carrierBand].label },
      { label: "Band for UPS surcharges", value: WEIGHT_BANDS[upsBand].label },
    ],
  });

  // 3. USPS nonstandard fee
  const uspsRows = quote.rows.filter((r) => r.carrier === "USPS");
  const uspsLive = uspsRows.filter((r) => r.live != null).length;
  const uspsChart = uspsRows.filter(fromChart).length;
  add({
    id: "usps-fee",
    title: "USPS nonstandard (oversize) fee",
    summary: !feeCfg.enabled
      ? "The fee is switched off in Settings, so none is added."
      : fee.total > 0
        ? `This box pays ${money(fee.total)} (${uspsFeeReason(fee)}). ${b?.uspsFeeAddedTo ? `It was added to ${plural(b.uspsFeeAddedTo, "USPS price")} from the rate chart.` : "Live USPS quotes already include it, so nothing is added."}`
        : "This box is not long or big enough for a USPS nonstandard fee.",
    why: [
      `USPS Ground Advantage charges extra for long or large boxes: ${money(feeCfg.length22)} when the longest side is over ${USPS_NONSTANDARD_LENGTH_IN}" (up to ${USPS_NONSTANDARD_LONG_IN}"), ${money(feeCfg.length30)} over ${USPS_NONSTANDARD_LONG_IN}", and ${money(feeCfg.volume)} more over 2 cubic feet (${num(USPS_NONSTANDARD_VOLUME_CUBIC_IN)} in³). Only one length fee applies.`,
      "A live USPS quote is priced for this exact box, so it already includes the fee. The rate chart is priced by weight only, so when a USPS price had to come from the chart, the fee is added to it. That way it's counted exactly once. Step 5 shows each live quote broken into chart + fee.",
    ],
    figures: [
      { label: "Longest side", value: fee.longest == null ? "—" : `${num(fee.longest)}"` },
      { label: "Volume", value: exactCubic == null ? "—" : `${num(exactCubic)} in³` },
      { label: "Fee for this box", value: money(fee.total) },
      { label: "USPS prices from live quotes", value: `${uspsLive} of ${uspsRows.length}`, note: "fee already in them" },
      { label: "USPS prices from the rate chart", value: String(uspsChart), note: fee.total > 0 ? "fee added" : undefined },
    ],
  });

  // 4. Destination ZIPs
  const ev = input.zoneEvidence ?? null;
  const zoneChartOn = !!ev?.chart.loaded;
  const runZips = Object.values(input.zipSources).some((z) => Object.values(z).includes("run"));
  const SRC: Record<ZipSource, string> = {
    settings: "Set in Settings",
    report: "Most-shipped city in this zone (cost report)",
    distance: "Middle of the zone by distance",
    run: "From the rate chart's quote run",
    none: "No ZIP",
  };
  add({
    id: "zips",
    title: "Where each quote is sent to",
    summary: `Each warehouse is quoted to one ZIP in every zone (2–8), the same ZIPs the rate chart${quote.run ? ` of ${fmtDate(quote.run.createdAt)}` : ""} used.`,
    why: [
      "Shipping prices depend on distance, which carriers group into zones (2 is close, 8 is far). Rather than quote every ZIP in the country, the tool quotes one representative ZIP per zone from each warehouse.",
      "Which ZIP: one set in Settings wins; otherwise the city we shipped to most in that zone in the latest cost report (so the quote matches where orders really go); otherwise a ZIP in the middle of the zone by distance.",
      runZips
        ? "The rate chart's quote run kept the ZIPs it used, so the live quotes go to the same places. That keeps the live quote and the chart price comparable."
        : "The ZIPs follow today's Settings and cost report.",
      "The zone numbers here are UPS zones (Step 7, \"Which zones: UPS or USPS\", explains why). Each carrier is then priced at its own zone for the same ZIP: the UPS quote is at the UPS zone shown, and the USPS quote is USPS's real price to that ZIP, so it's at USPS's own zone for it." +
        (zoneChartOn ? " The \"USPS zone\" column shows what that is, from the USPS zone chart; a * marks a ZIP where USPS's zone differs from UPS's." : " Refresh the USPS zone chart (Settings) to see USPS's zone for each ZIP here."),
    ],
    tables: [
      {
        columns: ["Zone (UPS)", ...input.origins.flatMap((o) => [`${o.name} ZIP`, ...(zoneChartOn ? ["USPS zone"] : []), "Chosen because"])],
        rows: ZONES.map((z) => [
          String(z),
          ...input.origins.flatMap((o) => {
            const r = row(o.code, z, "GROUND_ADVANTAGE") ?? row(o.code, z, "GROUND_COM");
            const uz = ev?.quoteZipUspsZone[o.code]?.[String(z)] ?? null;
            return [r?.destZip || "—", ...(zoneChartOn ? [uz == null ? "—" : `${uz}${uz !== z ? " *" : ""}`] : []), SRC[input.zipSources[o.code]?.[String(z)] ?? "none"]];
          }),
        ]),
        note: zoneChartOn ? `* USPS's zone for this ZIP differs from the UPS zone; the USPS price is at USPS's zone.${ev?.chart.effectiveDate ? ` USPS zone chart effective ${ev.chart.effectiveDate}.` : ""}` : undefined,
      },
    ],
  });

  // 5. Quotes
  const failed = quote.rows.filter((r) => r.error);
  const liveN = quote.rows.filter((r) => r.live != null).length;
  // what USPS charges this box regardless of our Settings switch (the switch only decides whether we add it to chart prices)
  const boxFee = uspsNonstandardFee(product.dims, { ...feeCfg, enabled: true });
  const TOL = 0.05;
  const uspsLiveRows = uspsRows.filter((r) => r.live != null && r.chart != null);
  const other = (r: ProductQuoteRow) => round2(r.live! - r.chart! - boxFee.total);
  const matching = uspsLiveRows.filter((r) => Math.abs(other(r)) <= TOL).length;
  const feeMissing = boxFee.total > 0 ? uspsLiveRows.filter((r) => Math.abs(r.live! - r.chart!) <= TOL).length : 0;
  const upsLiveRows = quote.rows.filter((r) => r.carrier === "UPS" && r.live != null && r.chart != null);
  const avg = (xs: number[]) => (xs.length ? round2(xs.reduce((a, x) => a + x, 0) / xs.length) : null);
  const signed = (n: number | null) => (n == null ? "—" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${money(Math.abs(n))}`);
  const usedText = (r: ProductQuoteRow | null) => {
    if (!r) return "—";
    if (r.live != null) return `${money(r.live)} (live${r.carrier === "USPS" && boxFee.total > 0 ? ", fee already in it" : ""})`;
    if (r.chart != null) return r.carrier === "USPS" && fee.total > 0 ? `${money(r.chart + fee.total)} (chart + fee)` : `${money(r.chart)} (chart)`;
    return r.error ? `none (${r.error})` : "none";
  };
  const feeWhy =
    boxFee.total > 0
      ? `Why the Endicia live USPS quote is higher than the USPS chart: Endicia prices this exact box, so its quote includes the USPS nonstandard fee of ${money(boxFee.total)} (${uspsFeeReason(boxFee)}; Step 3). The USPS chart (the quote run) is priced by weight only, for a box with no size, so it never has the fee. Live − chart should therefore be ${money(boxFee.total)}; anything left over ("Other difference") is a real change in USPS's rates since the chart was built. The blend uses the live quote as it is and doesn't add the fee again; the fee is added only when a USPS price had to come from the chart.`
      : "This box has no USPS nonstandard fee, so the Endicia live quote and the USPS chart should match; any difference is a real change in USPS's rates since the chart was built.";
  const uspsSummary =
    boxFee.total > 0 && uspsLiveRows.length
      ? matching === uspsLiveRows.length
        ? ` Every live USPS quote is ${money(boxFee.total)} above the USPS chart: that's the USPS nonstandard fee (${uspsFeeReason(boxFee)}), which Endicia includes and the weight-only chart doesn't.`
        : ` ${matching} of ${uspsLiveRows.length} live USPS quotes match chart + the ${money(boxFee.total)} nonstandard fee within ${money(TOL)}.`
      : "";
  const warnings: string[] = [];
  if (failed.length) warnings.push(`${plural(failed.length, "quote")} failed: ${[...new Set(failed.map((r) => r.error))].slice(0, 3).join("; ")}. Their chart price is used where the chart has one.`);
  if (feeMissing) warnings.push(`${feeMissing} of ${uspsLiveRows.length} live USPS quotes equal the chart without the ${money(boxFee.total)} nonstandard fee, so the fee may be missing from Endicia's quote. The blend uses the live quote, so it would understate USPS for this box.`);
  const bigGap = boxFee.total === 0 ? uspsLiveRows.filter((r) => r.chart! > 0 && (r.live! - r.chart!) / r.chart! > 0.25).length : 0;
  if (bigGap) warnings.push(`${bigGap} live USPS quotes are more than 25% above the chart although this box has no nonstandard fee. Check the box size in Salsify, or whether USPS's rates changed.`);
  add({
    id: "quotes",
    title: "Prices: live quotes, with the rate chart as backup",
    summary: `${liveN} of ${quote.rows.length} prices are live quotes${failed.length ? `; ${failed.length} failed` : ""}.${uspsSummary}${quote.mode !== "live" ? " The tool is in simulated mode, so these are placeholder prices." : ""}`,
    why: [
      "For every warehouse and zone the tool asks three prices: USPS Ground Advantage (from Endicia), UPS Ground to a business address and UPS Ground to a home address (UPS charges more for homes).",
      "The live quote is used when there is one: it's the real price for this exact weight and box today. When a quote fails, the rate chart's price at the product's billable weight is used instead, so one failed call doesn't leave a hole.",
      feeWhy,
      `UPS live quotes are our negotiated rates${mix?.blend.upsQuotesIncludeFuel === false ? "" : " and include the fuel surcharge"}. The UPS chart is the same kind of quote at the billable weight, so UPS live and chart should match; a difference is a rate change.`,
      ...(boxFee.total > 0 && !feeCfg.enabled ? ["The nonstandard fee is switched off in Settings: that only stops it being added to chart prices. Endicia's live quotes still include it, because USPS charges it."] : []),
    ],
    figures: [
      ...(boxFee.total > 0 ? [{ label: "USPS nonstandard fee", value: money(boxFee.total), note: uspsFeeReason(boxFee) }] : []),
      ...(uspsLiveRows.length ? [{ label: boxFee.total > 0 ? "Live USPS = chart + fee" : "Live USPS = chart", value: `${matching} of ${uspsLiveRows.length}`, note: `within ${money(TOL)}` }] : []),
      { label: "USPS other difference (avg.)", value: signed(avg(uspsLiveRows.map(other))), note: "live − chart − fee" },
      { label: "UPS live − chart (avg.)", value: signed(avg(upsLiveRows.map((r) => round2(r.live! - r.chart!)))) },
    ],
    tables: input.origins
      .filter((o) => quote.rows.some((r) => r.origin === o.code))
      .flatMap((o) => [
        {
          title: `${o.name} (ships from ${o.zip}): USPS Ground Advantage`,
          columns: ["Zone", "Endicia live", "USPS chart", ...(boxFee.total > 0 ? ["Nonstandard fee", "Chart + fee"] : []), "Other difference", "Used in the blend"],
          rows: ZONES.map((z) => {
            const u = row(o.code, z, "GROUND_ADVANTAGE");
            const both = u?.live != null && u.chart != null;
            return [
              String(z),
              u?.live != null ? money(u.live) : u?.error ? `failed (${u.error})` : "—",
              money(u?.chart),
              ...(boxFee.total > 0 ? [`+${money(boxFee.total)}`, u?.chart != null ? money(u.chart + boxFee.total) : "—"] : []),
              both ? signed(other(u!)) : "—",
              usedText(u),
            ];
          }),
          note: boxFee.total > 0 ? `Endicia live = USPS chart + ${money(boxFee.total)} nonstandard fee + other difference.` : "Endicia live = USPS chart + other difference.",
        },
        {
          title: `${o.name}: UPS Ground`,
          columns: ["Zone", "Business live", "Business chart", "Home live", "Home chart", "Billed weight", "Used in the blend (business / home)"],
          rows: ZONES.map((z) => {
            const c = row(o.code, z, "GROUND_COM"), h = row(o.code, z, "GROUND_RES");
            const bw = c?.billedWeight ?? h?.billedWeight ?? null;
            return [
              String(z),
              c?.live != null ? money(c.live) : c?.error ? "failed" : "—",
              money(c?.chart),
              h?.live != null ? money(h.live) : h?.error ? "failed" : "—",
              money(h?.chart),
              bw ? `${num(bw)} lb (UPS)` : weightLabel(bill.upsTier),
              `${money(used(c))} / ${money(used(h))}`,
            ];
          }),
        },
      ]),
    warnings: warnings.length ? warnings : undefined,
  });

  if (!b || !mix) {
    add({
      id: "no-blend",
      title: "Blended cost",
      summary: "No blended cost: there's no processed Mango cost report yet.",
      why: ["The blend weighs these prices by where orders really go (which warehouse, which zone, homes or businesses, which carrier). All of that comes from a Mango cost report. Upload one under Cost reports, then run the walk-through again."],
    });
    return { partNumber: input.partNumber, name: product.name, mode: quote.mode, quotedAt: input.quotedAt, cost: null, headline: "No blended cost yet", steps: withHelp(steps) };
  }

  // 6. Warehouse split
  const codes = input.origins.map((o) => o.code);
  const inv = input.inventory;
  const ours = b.ourShipments;
  const nOurs = codes.reduce((a, c) => a + (ours[c] ?? 0), 0);
  const stocked = codes.filter((c) => (b.stock[c]?.onHand ?? 0) > 0);
  const basis = b.basis;
  const hasMango = !!b.inventoryAsOf;
  const ruleState = (k: string, order: string[]): Rule["state"] => (k === basis ? "used" : order.indexOf(k) < order.indexOf(basis) ? "skipped" : "later");
  const order = ["shipments", "stock-one", "stock-both", "few-shipments", "company"];
  const pendingRate = pendingAsOurs(b.shipmentCarriers).rate;
  const period = b.period ? ` (${b.period})` : " last month";
  add({
    id: "warehouses",
    title: "Which warehouse ships it",
    summary: `${Object.entries(b.shares).filter(([, s]) => s > 0).map(([c, s]) => `${pct(s, 0)} ${name(c)}`).join(", ")}. ${b.label}.`,
    why: [
      "The same box costs a different amount from each warehouse, because each one is a different distance from the customer. So first: what share of this product's orders does each warehouse ship?",
      `The tool tries these rules in order and uses the first that fits. The product's own history is best, but only once there are at least ${MIN_OWN_SHIPMENTS} shipments we paid for; fewer is too likely to be chance.`,
      "Shipments we paid for leave out UPS collect and third-party ones (the customer chose and paid the carrier). UPS shipments not on an invoice yet are counted at the share of this product's UPS shipments that turned out prepaid.",
      ...(b.understates ? ["Using one warehouse's usual zone mix for a product only it ships can understate the cost: that warehouse then also serves customers the other one normally covers, who are farther away."] : []),
    ],
    rules: [
      { text: `Its own shipments we paid for${period}, when there are at least ${MIN_OWN_SHIPMENTS}`, state: ruleState("shipments", order), note: `${num(round2(nOurs))} found` },
      { text: "Stocked in one warehouse only → 100% from there", state: ruleState("stock-one", order), note: stocked.length === 1 ? `stocked in ${name(stocked[0])}` : stocked.length ? "stocked in both" : "no stock on hand" },
      { text: "Stocked in both → 100% from the one with most stock (equal stock → company split)", state: ruleState("stock-both", order), note: stocked.length > 1 ? stocked.map((c) => `${name(c)} ${num(b.stock[c].onHand)}`).join(", ") : undefined },
      { text: "Its few shipments (under the minimum)", state: ruleState("few-shipments", order) },
      { text: "The company-wide split (every package in the cost report)", state: ruleState("company", order), note: hasMango ? undefined : "no Mango data for this part" },
    ],
    tables: [
      {
        columns: ["Warehouse", "On hand", "Shipments", "Collect / 3rd party", "UPS not invoiced", "Ours (counted)", "Company split", "Share used"],
        rows: codes.map((c) => [
          name(c),
          num(b.stock[c]?.onHand ?? 0),
          num(b.shipments[c] ?? 0),
          num(b.collectShipments[c] ?? 0),
          num(inv?.pendingShipments?.[c] ?? 0),
          num(round2(ours[c] ?? 0)),
          `${pct(mix.originSplit[c] ?? 0)} (${num(mix.originCounts?.[c] ?? 0)} pkgs)`,
          pct(b.shares[c] ?? 0, 0),
        ]),
        note: [
          b.inventoryAsOf ? `Mango read ${b.inventoryAsOf.slice(0, 16).replace("T", " ")} UTC.` : "No Mango data for this part.",
          Object.keys(b.shipmentCarriers).length ? `By carrier: ${carrierCounts(b.shipmentCarriers)}.` : "",
          pendingRate != null && (inv?.pendingShipments && Object.values(inv.pendingShipments).some((x) => x > 0)) ? `Not-invoiced UPS counted at ${pct(pendingRate, 0)} (this product's prepaid share).` : "",
        ]
          .filter(Boolean)
          .join(" "),
      },
    ],
    warnings: b.inventoryError ? [`Mango couldn't be read: ${b.inventoryError}`] : undefined,
  });

  // 7. Which zone system
  const active = Object.entries(b.shares).filter(([, s]) => s > 0).map(([c]) => c);
  const f = mix.filter;
  add(zoneSystemStep(ev, input.origins.filter((o) => mix.originCounts?.[o.code]), active));

  // 8. Zone mix
  /** UPS / USPS packages per warehouse and zone column from the evidence, when they add up to the mix's counts (no channel filter or warranty exclusion in the way). */
  const split = (c: string, z: number) => {
    if (!ev) return null;
    const rows = ev.placed.filter((x) => x.origin === c && x.zone === z);
    const ups = rows.filter((x) => x.carrier !== "USPS").reduce((a, x) => a + x.count, 0);
    const usps = rows.filter((x) => x.carrier === "USPS").reduce((a, x) => a + x.count, 0);
    return { ups, usps };
  };
  const splitOk = !!ev && active.every((c) => ZONES.every((z) => { const x = split(c, z)!; return x.ups + x.usps === (mix.zoneCounts?.[c]?.[z] ?? 0); }));
  add({
    id: "zones",
    title: "How far the orders go (zone mix)",
    summary: `Each warehouse's prices are weighted by where its packages really went in the cost report (${fmtDate(mix.dateFrom)} to ${fmtDate(mix.dateTo)}).`,
    why: [
      "A product rarely has enough orders of its own to say how far they travel, so the tool uses the warehouse's whole mix: the share of all its packages that went to each zone. If 30% of a warehouse's packages go to zone 5, zone 5's price gets 30% of the weight.",
      "Each price's final weight = warehouse share (Step 6) × that warehouse's zone share. The weights add up to 100%.",
      "The zones are UPS zones, and both carriers' packages count: UPS packages in the zone on their invoice, USPS labels in the UPS zone they were placed in (Step 7).",
      f
        ? f.applied
          ? `The channel filter is on (Settings): only packages from ${f.include.join(", ")} count, ${num(f.kept)} of ${num(f.total)}.`
          : `The channel filter is on but couldn't be applied (${f.reason === "no-match" ? "no package is in a ticked channel" : "the report has no package detail"}), so every package counts.`
        : "Every package in the cost report counts (no channel filter).",
    ],
    tables: [
      {
        columns: ["Zone (UPS)", ...active.flatMap((c) => [`${name(c)} packages`, ...(splitOk ? ["UPS", "USPS"] : []), "Zone share", "Weight used"])],
        rows: ZONES.map((z) => [
          String(z),
          ...active.flatMap((c) => {
            const zs = mix.zoneMix[c]?.[z] ?? 0;
            const x = splitOk ? split(c, z)! : null;
            return [num(mix.zoneCounts?.[c]?.[z] ?? 0), ...(x ? [num(x.ups), num(x.usps)] : []), pct(zs), pct(zs * b.shares[c])];
          }),
        ]),
        note: active.map((c) => `${name(c)}: ${num(mix.originCounts?.[c] ?? 0)} packages in zones 2–8`).join("; "),
      },
    ],
    warnings: b.understates ? ["The zone mix is the warehouse's usual one even when it ships for everyone (see Step 6), so far zones may be under-weighted."] : undefined,
  });

  // 8. Home vs business
  const resAll = Object.values(mix.resCounts ?? {}).reduce((a, x) => ({ res: a.res + x.res, com: a.com + x.com }), { res: 0, com: 0 });
  add({
    id: "residential",
    title: "Homes vs businesses (UPS)",
    summary: active.map((c) => `${name(c)}: ${pct(mix.resShare[c] ?? 0.5, 0)} of UPS packages go to homes`).join("; ") + ".",
    why: [
      "UPS charges more to deliver to a home than to a business. USPS charges the same either way. So the UPS price is a blend: home share × home price + business share × business price.",
      `A warehouse's own home share is used when it shipped at least ${MIN_ORIGIN_SHIPMENTS_FOR_RES_SHARE} UPS packages; otherwise the whole company's share is used, which is steadier.`,
    ],
    tables: [
      {
        columns: ["Warehouse", "UPS home packages", "UPS business packages", "Own share", "Share used", "Why"],
        rows: active.map((c) => {
          const x = mix.resCounts?.[c] ?? { res: 0, com: 0 };
          const n = x.res + x.com;
          const enough = n >= MIN_ORIGIN_SHIPMENTS_FOR_RES_SHARE;
          return [name(c), num(x.res), num(x.com), n ? pct(x.res / n) : "—", pct(mix.resShare[c] ?? 0.5), enough ? `${num(n)} packages, enough for its own` : `only ${num(n)} packages: company's ${num(resAll.res)} of ${num(resAll.res + resAll.com)}`];
        }),
      },
    ],
  });

  // 9. Carrier choice
  const method = mix.blend.carrierMethod;
  const exMethod = expeditedMethod(mix.blend);
  const ownUps = (b.shipmentCarriers.UPS ?? 0) + pendingAsOurs(b.shipmentCarriers).ours;
  const ownUsps = b.shipmentCarriers.USPS ?? 0;
  const company = Object.values(mix.carrierMix).reduce((a, m) => ({ ups: a.ups + m.ups[carrierBand], usps: a.usps + m.usps[carrierBand] }), { ups: 0, usps: 0 });
  const src = b.carrier.source;
  add({
    id: "carrier",
    title: "Which carrier gets each order",
    summary:
      method === "cheapest"
        ? "Settings say to use the cheaper carrier for every order."
        : src === "product"
          ? `From this product's own shipments: ${pct(ownUsps / (ownUps + ownUsps), 0)} USPS.`
          : src === "warehouse"
            ? `From what each warehouse ships at "${WEIGHT_BANDS[carrierBand].label}": ${active.map((c) => `${name(c)} ${pct(b.carrier.uspsShare[c], 0)} USPS`).join(", ")}.`
            : "No shipment history at this weight, so the cheaper carrier is used.",
    why: [
      method === "cheapest"
        ? "With \"cheapest carrier\" (Settings), every order is priced at whichever of USPS and UPS is cheaper for that zone and address type. That's the best case, not what the warehouse necessarily does."
        : "With \"actual carrier mix\" (Settings), each order is split between USPS and UPS the way the warehouse really ships packages like this one. That's closer to what we actually pay than assuming the cheapest carrier every time.",
      ...(method === "actual-mix"
        ? [
            `The split comes from, in order: the product's own UPS and USPS shipments we paid for (at least ${MIN_OWN_SHIPMENTS}); else the warehouse's packages in the product's weight band (at least ${MIN_BAND_MIX_SHIPMENTS}); else every warehouse's packages in that band (at least ${MIN_BAND_MIX_SHIPMENTS}); else the cheaper carrier.`,
            exMethod === "exclude" ? "Packages whose customer paid to expedite are left out of the warehouse counts (Settings): the customer chose that service." : "Packages whose customer paid to expedite count like any other here.",
          ]
        : []),
    ],
    rules:
      method === "actual-mix"
        ? [
            { text: `This product's own shipments (≥ ${MIN_OWN_SHIPMENTS})`, state: src === "product" ? "used" : "skipped", note: `${num(round2(ownUsps))} USPS, ${num(round2(ownUps))} UPS` },
            { text: `The warehouse's packages at "${WEIGHT_BANDS[carrierBand].label}" (≥ ${MIN_BAND_MIX_SHIPMENTS})`, state: src === "warehouse" ? "used" : src === "product" ? "later" : "skipped" },
            { text: `Every warehouse's packages at that weight (≥ ${MIN_BAND_MIX_SHIPMENTS})`, state: src === "warehouse" ? "used" : src === "product" ? "later" : "skipped", note: `${num(company.usps)} USPS, ${num(company.ups)} UPS` },
            { text: "The cheaper carrier", state: src === "cheapest" ? "used" : "later" },
          ]
        : undefined,
    tables:
      method === "actual-mix" && src !== "product"
        ? [
            {
              columns: ["Warehouse", "USPS packages", "UPS packages", "Total", "USPS share used", "From"],
              rows: active.map((c) => {
                const m = mix.carrierMix[c];
                const u = m?.usps[carrierBand] ?? 0, p = m?.ups[carrierBand] ?? 0;
                const own = u + p >= MIN_BAND_MIX_SHIPMENTS;
                const s = b.carrier.uspsShare[c];
                return [name(c), num(u), num(p), num(u + p), s == null ? "cheaper carrier" : pct(s), own ? "its own packages" : s == null ? `too few (${num(company.usps + company.ups)} company-wide)` : "company-wide (too few of its own)"];
              }),
              note: `Weight band "${WEIGHT_BANDS[carrierBand].label}", from the USPS billable weight (${weightLabel(bill.uspsTier)}).`,
            },
          ]
        : undefined,
  });

  // 10. UPS surcharges
  const charges = mix.upsCharges ?? {};
  const fuelIn = mix.blend.upsQuotesIncludeFuel;
  const upsRow = (c: string) => {
    const all = charges[c];
    const band = all?.bands?.[upsBand];
    const useBand = !!band && band.packages >= MIN_BAND_MIX_SHIPMENTS;
    return { all, band, useBand, t: (useBand ? band : all) as UpsChargeTotals | undefined };
  };
  add({
    id: "surcharges",
    title: "UPS surcharges the quote can't see",
    summary: !mix.blend.upsSurcharges
      ? "UPS surcharges are switched off in Settings, so UPS quotes are used as they are."
      : active.map((c) => `${name(c)}: UPS prices + ${pct(b.carrier.upsUplift[c] ?? 0)}`).join("; ") + ".",
    why: [
      "A UPS quote covers the freight, the home-delivery charge and (usually) fuel. The invoice adds more that a quote can't know about: delivery-area surcharges, address corrections, large-package handling and so on.",
      `So the tool looks at what each warehouse really paid UPS in the cost report, takes the charges a quote doesn't include ("extra") and divides by the charges a quote does cover. UPS prices are raised by that ratio, capped at ${pct(MAX_UPS_UPLIFT, 0)} so an odd invoice can't run away with the cost.`,
      `The ratio is taken from the product's UPS weight band ("${WEIGHT_BANDS[upsBand].label}") when the warehouse shipped at least ${MIN_BAND_MIX_SHIPMENTS} UPS packages in it; otherwise from all its UPS packages.`,
      `From ${NO_UPS_SURCHARGE_FROM_LB} lb up, no ratio is added: those quotes already include additional handling, and that band matched what we paid without it.`,
      fuelIn ? "Fuel is counted as covered: Settings say live UPS quotes include it." : "Fuel is counted as extra: Settings say live UPS quotes don't include it.",
    ],
    formula: ["Covered = freight + home delivery + weight handling" + (fuelIn ? " + fuel" : ""), "Extra = other charges" + (fuelIn ? "" : " + fuel"), `Ratio = extra ÷ covered (0 to ${pct(MAX_UPS_UPLIFT, 0)})`],
    tables: mix.blend.upsSurcharges
      ? [
          {
            columns: ["Warehouse", "From", "Packages", "Freight", "Fuel", "Home", "Weight handling", "Other", "Covered", "Extra", "Ratio", "Used"],
            rows: active.map((c) => {
              const { t, useBand } = upsRow(c);
              const used = b.carrier.upsUplift[c] ?? 0;
              if (!t) return [name(c), "no UPS charges in the report", "—", "—", "—", "—", "—", "—", "—", "—", "—", pct(used)];
              const covered = t.freight + t.residential + (t.weightHandling ?? 0) + (fuelIn ? t.fuel : 0);
              const extra = t.other + (fuelIn ? 0 : t.fuel);
              const raw = covered > 0 ? extra / covered : 0;
              const from = WEIGHT_BANDS[upsBand].min >= NO_UPS_SURCHARGE_FROM_LB ? `${WEIGHT_BANDS[upsBand].label}: none added` : useBand ? WEIGHT_BANDS[upsBand].label : "all UPS packages";
              return [name(c), from, num(t.packages), money(t.freight), money(t.fuel), money(t.residential), money(t.weightHandling ?? 0), money(t.other), money(covered), money(extra), pct(raw), `${pct(used)}${raw > MAX_UPS_UPLIFT && used === MAX_UPS_UPLIFT ? " (capped)" : ""}`];
            }),
          },
        ]
      : undefined,
    warnings: mix.blend.upsSurcharges && active.some((c) => !charges[c]) ? ["Some warehouses have no UPS charge detail in this cost report (processed before charges were kept); reprocess it to get their ratio."] : undefined,
  });

  // 11. Cell prices
  const cells = b.cells.map((cell) => {
    const u = row(cell.origin, cell.zone, "GROUND_ADVANTAGE"), c = row(cell.origin, cell.zone, "GROUND_COM"), h = row(cell.origin, cell.zone, "GROUND_RES");
    const uspsBase = used(u);
    const addFee = uspsBase != null && fee.total > 0 && fromChart(u);
    const prices = { usps: uspsBase == null ? null : addFee ? uspsBase + fee.total : uspsBase, com: used(c), res: used(h) };
    const uplift = b.carrier.upsUplift[cell.origin] ?? 0;
    const k = 1 + uplift;
    const resShare = mix.resShare[cell.origin] ?? 0.5;
    const uspsShare = b.carrier.uspsShare[cell.origin] ?? null;
    const cost = cellCost(prices, resShare, { uspsShare, upsUplift: uplift });
    const ups = cellCost(prices, resShare, { uspsShare: 0, upsUplift: uplift });
    return { cell, prices, k, resShare, uspsShare, cost: cost == null ? null : round2(cost), ups, addFee, sources: [u, c, h].map((r) => (r?.live != null ? "live" : r?.chart != null ? "chart" : "none")) };
  });
  const mismatch = cells.filter((x) => (x.cost ?? -1) !== (x.cell.cost ?? -1));
  const top = [...cells].filter((x) => x.cost != null).sort((a, z) => z.cell.weight - a.cell.weight)[0];
  const example: string[] = [];
  if (top) {
    const { prices: p, k, resShare: r, uspsShare: s } = top;
    const com = p.com == null ? null : p.com * k, res = p.res == null ? null : p.res * k;
    example.push(`Example: ${name(top.cell.origin)}, zone ${top.cell.zone} (the biggest weight, ${pct(top.cell.weight)} of orders)`);
    if (k !== 1) example.push(`UPS business ${money(p.com)} × ${k.toFixed(3)} = ${money(com)}; UPS home ${money(p.res)} × ${k.toFixed(3)} = ${money(res)}`);
    if (s != null) {
      example.push(`UPS blend = ${pct(r)} × ${money(res)} + ${pct(1 - r)} × ${money(com)} = ${money(top.ups)}`);
      example.push(`Cell cost = ${pct(s)} × USPS ${money(p.usps)}${top.addFee ? " (incl. fee)" : ""} + ${pct(1 - s)} × UPS ${money(top.ups)} = ${money(top.cost)}`);
    } else {
      const minH = [p.usps, res].filter((x): x is number => x != null), minB = [p.usps, com].filter((x): x is number => x != null);
      example.push(`Home orders: cheaper of USPS ${money(p.usps)} and UPS home ${money(res)} = ${money(minH.length ? Math.min(...minH) : null)}`);
      example.push(`Business orders: cheaper of USPS ${money(p.usps)} and UPS business ${money(com)} = ${money(minB.length ? Math.min(...minB) : null)}`);
      example.push(`Cell cost = ${pct(r)} × home + ${pct(1 - r)} × business = ${money(top.cost)}`);
    }
  }
  add({
    id: "cells",
    title: "The cost of each warehouse and zone",
    summary: `${cells.length} warehouse/zone prices, each combining USPS and UPS the way Steps 9–11 say.`,
    why: [
      "Each warehouse/zone gets one expected price. UPS prices are first raised by the surcharge ratio (Step 11), then blended home/business (Step 9).",
      method === "actual-mix"
        ? "Then USPS and UPS are mixed by the warehouse's carrier split (Step 10): if it ships 40% of these packages USPS, the cell is 40% of the USPS price plus 60% of the UPS price."
        : "Then each order type takes the cheaper carrier: home orders the cheaper of USPS and UPS home, business orders the cheaper of USPS and UPS business.",
      "Each carrier's price in a cell is for that zone's quote ZIP (Step 4): the UPS price at the UPS zone, the USPS price at USPS's own zone for that ZIP.",
      "If a price is missing (no quote and no chart price), the other carrier's price is used for that cell; if both are missing, the cell has no price and drops out of the average (see coverage in Step 13).",
    ],
    formula: [
      "UPS price = quote × (1 + surcharge ratio)",
      "UPS blend = home share × UPS home + (1 − home share) × UPS business",
      method === "actual-mix" ? "Cell cost = USPS share × USPS + (1 − USPS share) × UPS blend" : "Cell cost = home share × min(USPS, UPS home) + (1 − home share) × min(USPS, UPS business)",
      ...example,
    ],
    tables: [
      {
        columns: ["Warehouse", "Zone", "Weight", "USPS", "UPS business", "UPS home", "Surcharge", "Home share", "USPS share", "UPS blend", "Cell cost", "Weight × cost"],
        rows: cells.map((x) => [
          name(x.cell.origin),
          String(x.cell.zone),
          pct(x.cell.weight),
          `${money(x.prices.usps)}${x.addFee ? " (chart + fee)" : x.sources[0] === "chart" ? " (chart)" : ""}`,
          `${money(x.prices.com)}${x.sources[1] === "chart" ? " (chart)" : ""}`,
          `${money(x.prices.res)}${x.sources[2] === "chart" ? " (chart)" : ""}`,
          `+${pct(x.k - 1)}`,
          pct(x.resShare, 0),
          x.uspsShare == null ? "cheapest" : pct(x.uspsShare, 0),
          money(x.ups),
          money(x.cost),
          x.cost == null ? "—" : money(x.cell.weight * x.cost),
        ]),
        highlight: top ? [cells.indexOf(top)] : undefined,
        note: "Weight = warehouse share × zone share. Live prices unless marked (chart).",
      },
    ],
    warnings: mismatch.length ? [`${plural(mismatch.length, "cell")} here differ from the blend's own figures (${mismatch.map((x) => `${name(x.cell.origin)} zone ${x.cell.zone}`).join(", ")}). Please report this: the walk-through should match exactly.`] : undefined,
  });

  // 12. Weighted average
  const covered = cells.filter((x) => x.cost != null);
  const coveredW = covered.reduce((a, x) => a + x.cell.weight, 0);
  const totalW = cells.reduce((a, x) => a + x.cell.weight, 0);
  const sum = covered.reduce((a, x) => a + x.cell.weight * x.cost!, 0);
  add({
    id: "average",
    title: "Averaging it out",
    summary: `Carrier cost ${money(b.gross)}: the weighted average of the ${covered.length} priced cells.`,
    why: [
      "Each cell's cost counts in proportion to how many orders it represents (its weight). Adding up weight × cost and dividing by the total weight gives the expected carrier cost of one order.",
      `Coverage is the share of the weight that had a price. Below 80% the cost is flagged incomplete: too much of where orders go wasn't priced.`,
      "The cheapest and most expensive single cells show what one order could cost at the extremes.",
    ],
    formula: [`Σ weight × cost = ${money(sum)}`, `÷ priced weight ${pct(coveredW)} = ${money(coveredW ? sum / coveredW : null)} → ${money(b.gross)}`],
    figures: [
      { label: "Carrier cost", value: money(b.gross) },
      { label: "Coverage", value: pct(b.coverage), note: `${pct(coveredW)} of ${pct(totalW)} weighted` },
      { label: "Cheapest cell", value: money(covered.length ? Math.min(...covered.map((x) => x.cost!)) : null) },
      { label: "Most expensive cell", value: money(covered.length ? Math.max(...covered.map((x) => x.cost!)) : null) },
      ...(b.cheapest ? [{ label: "Cheaper carrier on average", value: b.cheapest.carrier, note: `USPS ${money(b.cheapest.usps)} vs UPS ${money(b.cheapest.ups)}` }] : []),
    ],
    warnings: b.incomplete ? [`Only ${pct(b.coverage)} of the weight has a price, so this cost is incomplete.`] : undefined,
  });

  // 13. Expedited
  const ex = b.expedited;
  add({
    id: "expedited",
    title: "What customers paid to expedite",
    summary:
      ex.method === "net"
        ? `${money(ex.credit)} per order comes off (${ex.source === "product" ? "this product's own orders" : ex.source === "channels" ? "this product's sales channels" : "its warehouses' packages at this weight"}).`
        : ex.method === "full"
          ? "Nothing comes off: Settings count expedited orders at their full cost."
          : "Nothing comes off: Settings leave expedited orders out of the carrier split instead.",
    why: [
      "Shipping is free for most orders, but some customers pay to have their order expedited. That money offsets what the shipment cost us.",
      ex.method === "net"
        ? `With "net of customer payment" (the default), what customers paid is spread over every order and taken off. It comes from, in order: this product's own orders in the cost report (at least ${MIN_OWN_SHIPMENTS}); else the channels it sold through last month, each at what that channel's customers paid at this weight; else what customers paid on its warehouses' packages at this weight.`
        : ex.method === "full"
          ? "With \"full cost\", expedited orders count like any other and nothing is taken off."
          : "With \"leave out\", expedited packages don't count in the carrier split (Step 10), and nothing is taken off.",
    ],
    figures:
      ex.method === "net"
        ? [
            { label: "Credit per order", value: money(ex.credit) },
            ...(ex.source === "product" ? [{ label: "From", value: `${num(ex.shipments ?? 0)} orders, customers paid ${money(ex.paid ?? 0)}` }] : []),
          ]
        : undefined,
    tables:
      ex.source === "channels" && ex.channels?.length
        ? [{ columns: ["Channel", "Orders last month", "Customers paid per package"], rows: ex.channels.map((c) => [c.name, num(c.shipments), c.rate == null ? "not in the cost report (warehouse rate)" : money(c.rate)]) }]
        : undefined,
  });

  // 14. Result
  add({
    id: "result",
    title: "Blended cost",
    summary: `${money(b.cost)} per order${ex.credit ? ` (${money(b.gross)} carrier cost − ${money(ex.credit)} expedited)` : ""}.`,
    why: [
      "This is the expected shipping cost of one order of this product, mixing warehouses, distances, homes and businesses, and carriers the way its orders really go. It's the same figure the Product quote tab shows for these quotes.",
      "Live quotes change from day to day, so a later walk-through (or the Products tab's stored run) can differ by a few cents.",
      ...(b.understates ? ["It may be a little low: the product ships from one warehouse but that warehouse's usual (closer) zone mix is used (Step 6)."] : []),
    ],
    formula: [`Blended cost = carrier cost ${money(b.gross)}${ex.credit ? ` − expedited ${money(ex.credit)}` : ""} = ${money(b.cost)} (never below $0)`],
    result: money(b.cost),
    warnings: b.incomplete ? ["Incomplete: under 80% of the weight had a price."] : undefined,
  });

  return {
    partNumber: input.partNumber,
    name: product.name,
    mode: quote.mode,
    quotedAt: input.quotedAt,
    cost: money(b.cost),
    headline: `${money(b.cost)} per order${b.cheapest ? `; ${b.cheapest.carrier} is cheaper on average` : ""}`,
    steps: withHelp(steps),
  };
}

/** Column explanations per step id (the ⓘ on each table header); "*" holds ones shared by every step. */
const COLUMN_HELP: Record<string, Record<string, string>> = {
  "*": {
    Warehouse: "The warehouse the row is about.",
    Zone: "The shipping zone: how far the destination is from the warehouse, from 2 (close) to 8 (far).",
    "Zone (UPS)": "The UPS zone column (2 close … 8 far). The blended cost's zone columns are UPS zones; see Step 7.",
  },
  zips: {
    ZIP: "The destination ZIP every quote for this warehouse and zone is sent to: one representative ZIP per zone.",
    "USPS zone": "USPS's own zone from this warehouse to this ZIP, from the USPS zone chart. The USPS quote is priced at this zone. A * means it differs from the UPS zone of the row.",
    "Chosen because": "Why this ZIP: set in Settings; the city we shipped to most in this zone in the cost report; the ZIP the rate chart's quote run used; or a ZIP in the middle of the zone by distance.",
  },
  quotes: {
    "Endicia live": "USPS Ground Advantage price from Endicia today for this exact weight and box. It includes any USPS nonstandard (oversize) fee.",
    "USPS chart": "The USPS price in the rate chart (the quote run) at this product's USPS billable weight. Priced by weight only, so it never includes the nonstandard fee.",
    "Nonstandard fee": "The USPS nonstandard fee this box pays (long side over 22\" or 30\", or over 2 cubic feet). Endicia's live quote includes it; the chart doesn't.",
    "Chart + fee": "USPS chart price plus the nonstandard fee: what the live quote should be if USPS's rates haven't changed.",
    "Other difference": "Endicia live − USPS chart − nonstandard fee. $0.00 means the gap is fully explained by the fee; anything else is a change in USPS's rates since the chart was built.",
    "Used in the blend": "The price the blended cost uses: the live quote as it is (fee already in it), or, if the live quote failed, the chart price plus the fee.",
    "Business live": "UPS Ground to a business address, quoted live today at our negotiated rates.",
    "Business chart": "UPS Ground to a business address from the rate chart, at the weight UPS bills this box.",
    "Home live": "UPS Ground to a home address, quoted live today. Includes UPS's home-delivery charge.",
    "Home chart": "UPS Ground to a home address from the rate chart, at the weight UPS bills this box.",
    "Billed weight": "The weight UPS charges this box at: what UPS's quote said it billed, else the standard size rule (Step 2).",
    "Used in the blend (business / home)": "The UPS prices the blend uses: live when there is a quote, else the chart.",
  },
  warehouses: {
    "On hand": "Units of this product in stock at the warehouse, from Mango.",
    Shipments: "This product's shipments from the warehouse in the period shown (Mango / the cost report), all carriers and payers.",
    "Collect / 3rd party": "Shipments billed to the customer's or a third party's UPS account. We didn't pay or choose the carrier, so they're left out.",
    "UPS not invoiced": "UPS shipments not on an imported invoice yet, so who paid isn't known. They count at this product's share of prepaid UPS shipments.",
    "Ours (counted)": "Shipments we paid for: shipments − collect/third party − the part of not-invoiced UPS expected to be collect. This is what the warehouse split uses.",
    "Company split": "Share of all packages in the cost report shipped from this warehouse (every product). Used when the product has no usable data of its own.",
    "Share used": "The share of this product's orders the blend assigns to this warehouse, from the rule ticked above.",
  },
  zones: {
    packages: "Packages this warehouse shipped to this zone in the cost report (every product, both carriers).",
    UPS: "Of those, UPS packages (zone from the UPS invoice).",
    USPS: "Of those, USPS labels (placed in this UPS zone; see Step 7).",
    "Zone share": "This zone's share of the warehouse's packages in zones 2–8.",
    "Weight used": "How much this zone's price counts in the blend: warehouse share (Step 6) × zone share.",
  },
  residential: {
    "UPS home packages": "UPS Ground packages from this warehouse to home addresses in the cost report.",
    "UPS business packages": "UPS Ground packages from this warehouse to business addresses in the cost report.",
    "Own share": "This warehouse's own share of UPS packages going to homes.",
    "Share used": `The home share the blend uses: the warehouse's own when it has at least ${MIN_ORIGIN_SHIPMENTS_FOR_RES_SHARE} UPS packages, else the whole company's.`,
    Why: "Which share was used and why.",
  },
  carrier: {
    "USPS packages": "USPS labels from this warehouse in the product's weight band (cost report, every product).",
    "UPS packages": "UPS packages from this warehouse in the product's weight band (cost report, every product).",
    Total: "USPS + UPS packages in the band.",
    "USPS share used": `The share of orders priced at USPS: the warehouse's own split when it has at least ${MIN_BAND_MIX_SHIPMENTS} packages in the band, else every warehouse's, else the cheaper carrier.`,
    From: "Where the USPS share came from.",
  },
  surcharges: {
    From: "Which UPS packages the ratio is taken from: the product's UPS weight band when the warehouse has enough there, else all its UPS packages.",
    Packages: "UPS packages behind these charges.",
    Freight: "UPS Ground transportation charges (in the quote).",
    Fuel: "UPS fuel surcharge (in the quote when Settings say live quotes include fuel).",
    Home: "UPS residential (home delivery) charges (in the home quote).",
    "Weight handling": "Additional handling charged by weight over 50 lb (in the quote at those weights).",
    Other: "Everything else on the invoice a quote can't see: delivery-area surcharges, address corrections, large-package and size-based handling, and so on.",
    Covered: "Charges a quote already covers: freight + home + weight handling (+ fuel when quotes include it).",
    Extra: "Charges a quote doesn't cover: other (+ fuel when quotes leave it out).",
    Ratio: "Extra ÷ covered: how much to add to a UPS quote for what it can't see.",
    Used: `The ratio added to this warehouse's UPS prices (capped at ${pct(MAX_UPS_UPLIFT, 0)}; none from ${NO_UPS_SURCHARGE_FROM_LB} lb).`,
  },
  cells: {
    Weight: "How much this warehouse/zone counts: warehouse share × zone share.",
    USPS: "The USPS price used: the Endicia live quote (fee included), or chart + fee when it failed.",
    "UPS business": "The UPS business price used, before the surcharge ratio.",
    "UPS home": "The UPS home price used, before the surcharge ratio.",
    Surcharge: "The UPS surcharge ratio added to both UPS prices (Step 11).",
    "Home share": "Share of UPS orders going to homes (Step 9).",
    "USPS share": "Share of orders priced at USPS (Step 10); \"cheapest\" means each order takes the cheaper carrier.",
    "UPS blend": "Home share × UPS home + business share × UPS business, both after the surcharge.",
    "Cell cost": "The expected cost of one order from this warehouse to this zone.",
    "Weight × cost": "Cell cost × weight: this cell's contribution to the blended cost. These add up to the carrier cost (Step 13).",
  },
  expedited: {
    Channel: "A sales channel the product sold through last month.",
    "Orders last month": "The product's orders from this channel last month.",
    "Customers paid per package": "What this channel's customers paid to expedite, spread over all its packages at this weight.",
  },
  "zone-system": {
    "UPS packages": "Prepaid UPS Ground packages from this warehouse in the cost report, in the zone printed on their UPS invoice.",
    "USPS labels": "USPS Ground Advantage labels from this warehouse, placed in this UPS zone column by one of the methods to the right.",
    "By ZIP prefix": "Placed by an exact match: our UPS packages from the same warehouse went to the same 3-digit destination ZIP prefix, and this is their UPS zone. Needs Mango's destination ZIP.",
    "By city": "No UPS package went to that ZIP prefix, so the UPS zone of our UPS packages to the same destination city is used.",
    "By distance": "No prefix or city match, so the zone is estimated from the distance to the city, using zone boundaries learned from this warehouse's UPS invoices.",
    "By USPS chart": "No UPS match and the city couldn't be located, so USPS's own zone from the USPS zone chart is used.",
    "By state": "Only the destination state could be located, so the zone is estimated from the state.",
    "USPS zone same": "Labels whose real USPS zone (USPS zone chart + destination ZIP) is the same as this column's zone.",
    "USPS zone differs": "Labels whose real USPS zone is different from this column, with the most common real zone. USPS charged them at that zone.",
    "USPS zone unknown": "Labels with no real USPS zone: no destination ZIP in the report, or no zone chart for that prefix.",
  },
};

/** The explanation for one column of a step's table ("<warehouse> ZIP" / "<warehouse> packages" match "ZIP" / "packages"). */
export function columnHelpFor(stepId: string, column: string): string | null {
  const own = COLUMN_HELP[stepId] ?? {};
  const shared = COLUMN_HELP["*"];
  if (own[column]) return own[column];
  if (shared[column]) return shared[column];
  const last = column.split(" ").at(-1)!;
  return (column.includes(" ") ? own[last] : undefined) ?? null;
}

/** What each step is for (the ⓘ next to its title). */
const STEP_HELP: Record<string, string> = {
  product: "The two facts everything else is built on: the packed weight and the box size, read from Salsify.",
  billable: "Carriers charge by the bigger of real weight and dimensional (size) weight. This step works out the weight each carrier really bills, which picks the rate-chart price and the weight bands used later.",
  "usps-fee": "USPS charges extra for long or large boxes. This step works out whether this box pays it, and makes sure it's counted once: live quotes include it, chart prices don't.",
  zips: "Prices depend on distance. The tool quotes one representative destination ZIP per zone from each warehouse; this step shows which ZIP and why.",
  quotes: "The three prices per warehouse and zone (USPS, UPS business, UPS home): live quotes today, with the rate chart as backup, and how the live USPS quote relates to the chart.",
  "no-blend": "Without a processed cost report there's no history of where orders go, so prices can't be weighted into a blended cost.",
  warehouses: "Each warehouse is a different distance from customers, so the blend first decides what share of this product's orders each warehouse ships.",
  "zone-system": "Explains which zone system the zone columns use (UPS zones), how each UPS package and USPS label got its zone, and how often USPS's own zone agrees.",
  zones: "How far orders travel: each warehouse's share of packages per zone, which sets how much each zone's price counts.",
  residential: "UPS charges more to deliver to homes. This step sets the home vs business share used to blend the two UPS prices.",
  carrier: "Decides how much of each order is priced at USPS vs UPS: the way the warehouse really ships packages like this one, or the cheaper carrier.",
  surcharges: "UPS invoices add charges a quote can't see. This step measures them from what we really paid and raises UPS prices by that ratio.",
  cells: "Combines the prices and shares from the steps above into one expected cost per warehouse and zone, with a worked example.",
  average: "Averages the warehouse/zone costs, each weighted by how many orders it represents, into one carrier cost per order.",
  expedited: "Some customers pay to expedite. With the default setting that money offsets our cost, so it comes off here.",
  result: "The final blended shipping cost per order for this product.",
};

/** Explanations for the summary figures, per step id ("*" shared). */
const FIGURE_HELP: Record<string, Record<string, string>> = {
  "*": {},
  product: {
    "Part number": "The SKU looked up in Salsify.",
    Name: "The product name in Salsify.",
    "Shipping weight": "The packed shipping weight in Salsify, in pounds.",
    "Box (L × W × H)": "The shipping box size in Salsify, in inches. Used for dimensional weight and the USPS nonstandard fee.",
    Source: "Which Salsify fields the weight and size came from: the shipping fields, or the UPC (retail package) fields as a fallback.",
  },
  billable: {
    "UPS billable": "The weight UPS charges: the bigger of the real weight (rounded up to a pound) and the size weight (length × width × height ÷ 139). What UPS's quote said it billed wins when it says.",
    "USPS billable": "The weight USPS charges: the real weight, or the size weight (÷ 166) for boxes over 1 cubic foot when that's bigger. Ounce steps under 1 lb.",
    "Band for the carrier split": "The weight band used to look up how often the warehouse ships packages like this USPS vs UPS (from the USPS billable weight).",
    "Band for UPS surcharges": "The weight band used for the UPS surcharge ratio (from the UPS billable weight, the weight UPS charges at).",
  },
  "usps-fee": {
    "Longest side": "The box's longest side. Over 22\" or 30\" triggers a USPS length fee.",
    Volume: "Length × width × height (exact sides). Over 3,456 in³ (2 cubic feet) triggers the USPS volume fee.",
    "Fee for this box": "The USPS nonstandard fee this box pays under Settings (0 when switched off or the box is small enough).",
    "USPS prices from live quotes": "USPS prices that came from Endicia live quotes. These already include the fee.",
    "USPS prices from the rate chart": "USPS prices that had to come from the chart because a live quote failed. The fee is added to these.",
  },
  quotes: {
    "USPS nonstandard fee": "What USPS charges this box for its size, which Endicia's live quote includes and the weight-only chart doesn't.",
    "Live USPS = chart + fee": "Live USPS quotes that equal the chart price plus the fee, within 5¢: the gap is fully explained by the fee.",
    "Live USPS = chart": "Live USPS quotes that equal the chart price within 5¢.",
    "USPS other difference (avg.)": "Average of live − chart − fee across zones: a real change in USPS's rates since the chart was built.",
    "UPS live − chart (avg.)": "Average of UPS live − chart across zones: a real change in UPS's rates since the chart was built.",
  },
  average: {
    "Carrier cost": "The weighted average of every warehouse/zone cost, before what customers paid to expedite comes off.",
    Coverage: "The share of the weighting that had a price. Under 80% the cost is flagged incomplete.",
    "Cheapest cell": "The lowest single warehouse/zone cost: the best case for one order.",
    "Most expensive cell": "The highest single warehouse/zone cost: the worst case for one order.",
    "Cheaper carrier on average": "USPS vs UPS (home/business blend with surcharges), each averaged over the same orders. Shows which carrier is cheaper for this product overall.",
  },
  expedited: {
    "Credit per order": "What customers paid to expedite, spread over every order, taken off the carrier cost.",
    From: "The product's own orders and what their customers paid in all.",
  },
  "zone-system": {
    "UPS packages (invoice zone)": "Prepaid UPS Ground packages in the cost report. Each uses the zone printed on its UPS invoice.",
    "USPS labels placed": "USPS Ground Advantage labels placed in a UPS zone column (they carry no zone of their own).",
    "Placed by ZIP prefix": "Share of USPS labels placed by an exact 3-digit destination ZIP prefix match with our UPS packages.",
    "USPS labels with a real USPS zone": "Labels whose real USPS zone is known from the USPS zone chart and their destination ZIP.",
    "Real USPS zone = column": "Of those, the share placed in the column matching their real USPS zone; \"one zone off\" counts those a single zone away.",
    "USPS labels with no destination ZIP": "Labels the cost report had no destination ZIP for, so they couldn't be matched by prefix or zoned with USPS's chart.",
    "USPS zone chart": "The USPS zone chart (Settings, refreshed from USPS) used to find each label's real USPS zone.",
  },
};

/** Explanations for each rule in a step's rule list, by position. */
const RULE_HELP: Record<string, string[]> = {
  warehouses: [
    `Best evidence: where this product really shipped from. Needs at least ${MIN_OWN_SHIPMENTS} shipments we paid for, so a couple of odd orders can't decide it.`,
    "With too few shipments, stock decides: if only one warehouse has it, that warehouse ships every order.",
    "If both have stock, the one holding most usually ships it, so it gets 100%. With equal stock, the company-wide split is used.",
    "With no stock anywhere but a few shipments, those few shipments set the split.",
    "With no product data at all, the share of all packages each warehouse shipped in the cost report.",
  ],
  carrier: [
    `The product's own USPS vs UPS shipments we paid for, when there are at least ${MIN_OWN_SHIPMENTS}.`,
    `How this warehouse shipped all packages in the product's weight band, when it has at least ${MIN_BAND_MIX_SHIPMENTS}.`,
    `How every warehouse together shipped that weight band, when there are at least ${MIN_BAND_MIX_SHIPMENTS}.`,
    "With no history at this weight, each order is priced at the cheaper carrier.",
  ],
};

function withHelp(steps: WalkStep[]): WalkStep[] {
  const placement = USPS_PLACEMENT.map((m) => COLUMN_HELP["zone-system"][m.column] ?? null);
  return steps.map((st) => {
    const figHelp = { ...FIGURE_HELP["*"], ...FIGURE_HELP[st.id] };
    const ruleHelp = st.id === "zone-system" ? placement : RULE_HELP[st.id];
    return {
      ...st,
      help: st.help ?? STEP_HELP[st.id] ?? null,
      ...(st.tables ? { tables: st.tables.map((t) => ({ ...t, columnHelp: t.columns.map((c) => columnHelpFor(st.id, c)) })) } : {}),
      ...(st.figures ? { figures: st.figures.map((f) => ({ ...f, help: f.help ?? figHelp[f.label] ?? null })) } : {}),
      ...(st.rules ? { rules: st.rules.map((r, i) => ({ ...r, help: r.help ?? ruleHelp?.[i] ?? null })) } : {}),
    };
  });
}

/** The step that says which zone system the blend uses (UPS zones), how every package got its zone, and why. */
function zoneSystemStep(ev: ZoneEvidence | null, origins: { code: string; name: string }[], active: string[]): Omit<WalkStep, "n"> {
  const why = [
    "Every price and every package count in this blend sits in a zone \"column\" (2 to 8). Both carriers share the same columns so they can be compared for the same customers: one quote ZIP per column, priced on UPS and on USPS.",
    "The columns are UPS zones. Every UPS package on our invoices says which UPS zone it went to, so UPS packages simply go in that column. USPS labels in the Mango export don't carry a zone, so each one has to be placed in a column.",
    "A USPS label goes in the UPS zone that our UPS packages from the same warehouse had to the same 3-digit destination ZIP prefix. Zones are set by that prefix, so this is an exact match, and it's possible because Mango's report now includes the destination ZIP. Only when no UPS package went to that prefix does it fall back to the same city, then an estimate by distance, then USPS's own zone, then the state.",
    "USPS's real zone for each label (from the USPS zone chart and the destination ZIP) is also kept. The table shows how often it agrees with the column the label was placed in. The Carrier choice report prices USPS labels at that real USPS zone.",
    "The USPS prices themselves are never at a UPS zone: each column's USPS price is USPS's real price to that column's quote ZIP (Step 4), so it's at USPS's zone for that ZIP.",
  ];
  if (!ev) return { id: "zone-system", title: "Which zones: UPS or USPS", summary: "The zone columns are UPS zones; USPS labels are placed in them by destination ZIP prefix; each carrier is priced at its own zone for the same ZIP.", why };

  const usps = ev.placed.filter((x) => x.carrier === "USPS" && ZONES.includes(x.zone));
  const ups = ev.placed.filter((x) => x.carrier !== "USPS" && ZONES.includes(x.zone));
  const nUsps = usps.reduce((a, x) => a + x.count, 0);
  const nUps = ups.reduce((a, x) => a + x.count, 0);
  const by = (src: string) => usps.filter((x) => x.source === src).reduce((a, x) => a + x.count, 0);
  const real = ev.uspsReal.filter((x) => ZONES.includes(x.zone));
  const known = real.filter((x) => x.uspsZone != null);
  const nKnown = known.reduce((a, x) => a + x.count, 0);
  const same = known.filter((x) => x.uspsZone === x.zone).reduce((a, x) => a + x.count, 0);
  const off1 = known.filter((x) => Math.abs((x.uspsZone ?? 0) - x.zone) === 1).reduce((a, x) => a + x.count, 0);
  const rough = by("distance") + by("distance-state");
  const share = (n: number, d: number) => (d ? `, ${pct(n / d, 0)}` : "");

  const tables: StepTable[] = origins
    .filter((o) => ev.placed.some((x) => x.origin === o.code))
    .map((o) => ({
      title: `${o.name}${active.includes(o.code) ? "" : " (not used for this product)"}`,
      columns: ["Zone (UPS)", "UPS packages", "USPS labels", ...USPS_PLACEMENT.map((m) => m.column), "USPS zone same", "USPS zone differs", "USPS zone unknown"],
      rows: ZONES.map((z) => {
        const at = <T extends { origin: string; zone: number }>(rows: T[]) => rows.filter((x) => x.origin === o.code && x.zone === z);
        const sum = (rows: { count: number }[]) => rows.reduce((a, x) => a + x.count, 0);
        const u = at(usps);
        const r = at(real);
        const diff = r.filter((x) => x.uspsZone != null && x.uspsZone !== z);
        const top = [...diff].sort((a, b2) => b2.count - a.count)[0];
        const nDiff = sum(diff);
        return [
          String(z),
          num(sum(at(ups))),
          num(sum(u)),
          ...USPS_PLACEMENT.map((m) => num(sum(u.filter((x) => x.source === m.source)))),
          num(sum(r.filter((x) => x.uspsZone === z))),
          nDiff ? `${num(nDiff)} (mostly USPS zone ${top.uspsZone})` : "0",
          num(sum(r.filter((x) => x.uspsZone == null))),
        ];
      }),
    }));

  const warnings: string[] = [];
  if (!ev.chart.loaded) warnings.push("There's no USPS zone chart yet (Settings → USPS zone chart → Refresh from USPS), so USPS's real zones can't be shown or checked.");
  if (ev.uspsZones && !ev.uspsZones.hasZipColumn) warnings.push("This cost report has no destination ZIP column, so USPS labels were placed by city or distance instead of by ZIP prefix. Import a report that includes destinationzip.");
  if (nUsps && rough / nUsps > 0.2) warnings.push(`${pct(rough / nUsps, 0)} of USPS labels were placed by an estimate (distance or state) rather than a ZIP or city match, so their zone is less certain.`);
  if (!real.length && nUsps) warnings.push("This cost report has no per-package detail, so USPS's real zones can't be compared. Reprocess or re-import it.");

  return {
    id: "zone-system",
    title: "Which zones: UPS or USPS",
    summary: `The zone columns are UPS zones. ${num(nUps)} UPS packages use the zone on their invoice; ${num(nUsps)} USPS labels were placed in them, ${pct(nUsps ? by("ups-zip3") / nUsps : 0, 0)} by an exact ZIP-prefix match.${nKnown ? ` ${pct(same / nKnown, 0)} of USPS labels landed in the column matching their real USPS zone.` : ""}`,
    why,
    rules: USPS_PLACEMENT.map((m) => ({ text: m.label, state: by(m.source) > 0 ? ("used" as const) : ("skipped" as const), note: `${plural(by(m.source), "label")}${share(by(m.source), nUsps)}` })),
    figures: [
      { label: "UPS packages (invoice zone)", value: num(nUps) },
      { label: "USPS labels placed", value: num(nUsps) },
      { label: "Placed by ZIP prefix", value: pct(nUsps ? by("ups-zip3") / nUsps : null, 0) },
      { label: "USPS labels with a real USPS zone", value: `${num(nKnown)} of ${num(real.reduce((a, x) => a + x.count, 0))}` },
      ...(nKnown ? [{ label: "Real USPS zone = column", value: pct(same / nKnown, 0), note: `${pct(off1 / nKnown, 0)} one zone off` }] : []),
      ...(ev.uspsZones ? [{ label: "USPS labels with no destination ZIP", value: num(ev.uspsZones.noZip) }] : []),
      { label: "USPS zone chart", value: ev.chart.loaded ? `effective ${ev.chart.effectiveDate ?? "date unknown"}` : "none yet" },
    ],
    tables: tables.map((t, i) => (i === tables.length - 1 ? { ...t, note: "Counts cover every package in the cost report (before any channel filter). \"USPS zone same / differs\" compares each label's column with USPS's real zone from the zone chart." } : t)),
    warnings: warnings.length ? warnings : undefined,
  };
}

/**
 * Why each quote ZIP was chosen: today's Settings ZIP, the cost report's most-shipped city, or the mid-zone one; a
 * run that kept its own ZIPs and matches neither is "run".
 */
export function zipSourcesFor(
  origins: { code: string }[],
  zips: Record<string, Record<string, string>>,
  settingsZips: Record<string, Record<string, string>>,
  fromReport: Record<string, Record<number, string>>,
  fromRun: boolean,
): Record<string, Record<string, ZipSource>> {
  return Object.fromEntries(
    origins.map((o) => [
      o.code,
      Object.fromEntries(
        ZONES.map((z) => {
          const zip = zips[o.code]?.[String(z)];
          const src: ZipSource = !zip ? "none" : settingsZips[o.code]?.[String(z)] === zip ? "settings" : fromReport[o.code]?.[z] === zip ? "report" : fromRun ? "run" : "distance";
          return [String(z), src];
        }),
      ),
    ]),
  );
}
