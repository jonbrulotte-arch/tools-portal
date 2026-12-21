import ExcelJS from "exceljs";
import { getSetting, USPS_NONSTANDARD_DEFAULTS } from "@/lib/settings";
import { uspsNonstandardFee, USPS_NONSTANDARD_LENGTH_IN, USPS_NONSTANDARD_LONG_IN, USPS_NONSTANDARD_VOLUME_CUBIC_IN } from "@/lib/shipping/dims";
import { loadProductItem } from "@/lib/shipping/product-rates-view";
import { blendContext } from "@/lib/shipping/blended-view";
import { bandIndex, channelPaidDetail, MAX_UPS_UPLIFT, MIN_BAND_MIX_SHIPMENTS, MIN_ORIGIN_SHIPMENTS_FOR_RES_SHARE, MIN_OWN_SHIPMENTS, NO_UPS_SURCHARGE_FROM_LB, WEIGHT_BANDS } from "@/lib/shipping/blended-cost";
import { loadBlendShipments, type ProductShipment } from "@/lib/shipping/blended-shipments";
import { expeditedMethod, includedChannels } from "@/lib/shipping/channel-filter";

// One product's blended cost as a workbook that shows the whole calculation, for validating the method: every input
// on its own (blue), every step a live formula (black; green when it links to another tab), and a check that the
// workbook lands on the same cost as the app. Mirrors blendedCost(), warehouseShare(), cellOpts() and
// expeditedCredit() in blended-cost.ts; if those change, this has to change with them.

const FONT = "Arial";
const BLUE = "FF0000FF", GREEN = "FF008000", GRAY = "FF6B7280", WHITE = "FFFFFFFF";
const HEAD_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2563EB" } };
const SECTION_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE7F1FB" } };
const RESULT_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5F4E4" } };
const MONEY = '"$"#,##0.00;-"$"#,##0.00;"-"';
const MONEY4 = '"$"#,##0.0000';
const PCT = "0.0%";
const INT = "#,##0";
const THIN: Partial<ExcelJS.Borders> = { bottom: { style: "thin", color: { argb: "FFE5E7EB" } } };

const SERVICE: Record<string, string> = { GROUND_ADVANTAGE: "USPS Ground Advantage", GROUND_COM: "UPS Ground (commercial)", GROUND_RES: "UPS Ground (residential)" };
const COUNTED: Record<ProductShipment["counted"], string> = {
  ours: "Counted (ours)",
  pending: "UPS not invoiced yet (counted at the product's checked share)",
  collect: "Not counted: collect / third party",
  "not-placed": "Not placed in a warehouse",
  "not-in-report": "Not counted: not in a cost report yet (channel unknown)",
  "other-channel": "Not counted: channel not ticked",
};

type F = { formula: string };
const f = (formula: string): F => ({ formula });
/** Excel's version of the app's mixOf(share, a, b): a weighted average of two prices, else whichever exists. */
const mixOf = (s: string, a: string, b: string) => `IF(AND(ISNUMBER(${a}),ISNUMBER(${b})),${s}*${a}+(1-${s})*${b},IF(ISNUMBER(${a}),${a},IF(ISNUMBER(${b}),${b},"")))`;
/** The cheaper of two prices, else whichever exists. */
const minOf = (a: string, b: string) => `IF(AND(ISNUMBER(${a}),ISNUMBER(${b})),MIN(${a},${b}),IF(ISNUMBER(${a}),${a},IF(ISNUMBER(${b}),${b},"")))`;
const ref = (sheet: string, addr: string) => `'${sheet}'!${addr}`;

export async function productBlendWorkbook(itemId: string): Promise<{ buf: Buffer; fileName: string } | { error: string } | null> {
  const item = await loadProductItem(itemId);
  if (!item) return null;
  const b = item.blended;
  if (!b || b.cost == null) return { error: "This product has no blended cost to explain (its quotes failed, or there's no cost report yet)." };
  const [s, ctx] = await Promise.all([getSetting("shippingRates"), blendContext([item.partNumber])]);
  const mix = ctx.mix;
  if (!mix) return { error: "There's no processed cost report to explain the blended cost with." };
  const inv = ctx.inventory.get(item.partNumber) ?? null;
  const name = (c: string) => s.origins.find((o) => o.code === c)?.name ?? c;
  const ordered = (codes: string[]) => [...new Set(codes)].sort((a, z) => s.origins.findIndex((o) => o.code === a) - s.origins.findIndex((o) => o.code === z));
  const used = ordered(Object.keys(b.shares).filter((o) => b.shares[o] > 0));
  const carrierLb = item.uspsBillable ?? item.upsBillable ?? 0;
  const upsLb = item.upsBillable ?? item.uspsBillable ?? 0;
  const iBand = bandIndex(carrierLb), jBand = bandIndex(upsLb);
  const method = expeditedMethod(mix.blend);
  const drill = await loadBlendShipments({ part: item.partNumber, ups: item.upsBillable ?? undefined, usps: item.uspsBillable ?? undefined, ...(item.dims ?? {}), origins: used });

  const wb = new ExcelJS.Workbook();
  wb.creator = "Tools Portal";
  wb.calcProperties.fullCalcOnLoad = true;
  // tabs in reading order; filled in dependency order below
  const tabs = ["Summary", "Inputs", "Calculation", "Quotes", "Carrier mix & surcharges", "Expedited credit", "Shipments", "Packages by channel", "Methodology"] as const;
  const ws = Object.fromEntries(tabs.map((t) => [t, wb.addWorksheet(t, { properties: { defaultRowHeight: 15 }, views: [{ showGridLines: false }] })])) as Record<(typeof tabs)[number], ExcelJS.Worksheet>;

  // ── styling helpers ──
  const style = (c: ExcelJS.Cell, o: { bold?: boolean; color?: string; size?: number; italic?: boolean; fmt?: string; fill?: ExcelJS.Fill; wrap?: boolean; align?: "left" | "right" | "center" } = {}) => {
    c.font = { name: FONT, size: o.size ?? 10, bold: o.bold, italic: o.italic, color: o.color ? { argb: o.color } : undefined };
    if (o.fmt) c.numFmt = o.fmt;
    if (o.fill) c.fill = o.fill;
    if (o.wrap || o.align) c.alignment = { wrapText: o.wrap, vertical: "top", horizontal: o.align };
  };
  const title = (w: ExcelJS.Worksheet, text: string, sub?: string) => {
    w.getCell("A1").value = text;
    style(w.getCell("A1"), { bold: true, size: 14 });
    if (sub) {
      w.getCell("A2").value = sub;
      style(w.getCell("A2"), { color: GRAY, italic: true });
    }
  };
  const section = (w: ExcelJS.Worksheet, row: number, text: string, cols: number) => {
    w.getCell(row, 1).value = text;
    for (let c = 1; c <= cols; c++) style(w.getCell(row, c), { bold: true, fill: SECTION_FILL, size: 11 });
  };
  const header = (w: ExcelJS.Worksheet, row: number, heads: string[]) => {
    heads.forEach((h, i) => {
      const c = w.getCell(row, i + 1);
      c.value = h;
      style(c, { bold: true, color: WHITE, fill: HEAD_FILL, wrap: true, align: i === 0 ? "left" : "center" });
    });
    w.getRow(row).height = 30;
  };
  /** Writes a row; `kinds` marks inputs (blue), links to another tab (green), formulas (black). */
  const put = (w: ExcelJS.Worksheet, row: number, values: (ExcelJS.CellValue | F | undefined)[], fmts: (string | undefined)[] = [], kinds: ("in" | "link" | "calc" | "text" | undefined)[] = []) => {
    values.forEach((v, i) => {
      if (v === undefined) return;
      const c = w.getCell(row, i + 1);
      c.value = v as ExcelJS.CellValue;
      const kind = kinds[i] ?? (typeof v === "object" && v && "formula" in v ? ((v as F).formula.includes("!") ? "link" : "calc") : typeof v === "number" ? "in" : "text");
      style(c, { fmt: fmts[i], color: kind === "in" ? BLUE : kind === "link" ? GREEN : undefined });
      c.border = THIN;
    });
  };
  const note = (w: ExcelJS.Worksheet, row: number, text: string, col = 1) => {
    const c = w.getCell(row, col);
    c.value = text;
    style(c, { color: GRAY, italic: true });
  };

  // ── Quotes ──
  const q = ws.Quotes;
  title(q, "Quotes: the price of each warehouse, zone and service", `Live quotes from the ${item.mode} run of ${item.quotedAt.slice(0, 10)}, for this product's weight and box. "Used" is the live quote, else the rate chart's price (as the app does).`);
  q.columns = [{ width: 18 }, { width: 7 }, { width: 11 }, { width: 26 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 50 }];
  header(q, 4, ["Warehouse", "Zone", "Sent to ZIP", "Service", "Live quote ($)", "Rate chart ($)", "Used ($)", "Note"]);
  const quoteAt = new Map<string, string>(), liveAt = new Map<string, string>();
  let r = 5;
  for (const row of item.rows) {
    put(q, r, [name(row.origin), row.zone, row.destZip ?? "", SERVICE[row.service] ?? row.service, row.live ?? undefined, row.chart ?? undefined, f(`IF(ISNUMBER(E${r}),E${r},IF(ISNUMBER(F${r}),F${r},""))`), row.error ?? ""], [undefined, undefined, undefined, undefined, MONEY, MONEY, MONEY], ["text", "text", "text", "text", "in", "in", "calc", "text"]);
    quoteAt.set(`${row.origin}|${row.zone}|${row.service}`, ref("Quotes", `G${r}`));
    liveAt.set(`${row.origin}|${row.zone}|${row.service}`, ref("Quotes", `E${r}`));
    r++;
  }
  q.views = [{ state: "frozen", ySplit: 4, showGridLines: false }];

  // ── Carrier mix & surcharges ──
  const cm = ws["Carrier mix & surcharges"];
  const CM = "Carrier mix & surcharges";
  title(cm, "Carrier mix and UPS surcharge ratio", `From the newest processed cost report (${mix.dateFrom?.slice(0, 10) ?? "?"} to ${mix.dateTo?.slice(0, 10) ?? "?"})${mix.filter?.applied ? `, counting only the channels ticked in Settings (${mix.filter.include.join(", ")})` : ""}.`);
  cm.columns = [{ width: 20 }, { width: 14 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 46 }];
  section(cm, 4, `1. Carrier mix: our packages at ${WEIGHT_BANDS[iBand].label} (the band of the product's USPS billable weight, ${carrierLb} lb)`, 12);
  header(cm, 5, ["Warehouse", "USPS packages", "UPS packages", "Total", "USPS share"]);
  const mixOrigins = ordered([...Object.keys(mix.carrierMix), ...used]);
  const mixRow = new Map<string, number>();
  r = 6;
  for (const o of mixOrigins) {
    const m = mix.carrierMix[o];
    put(cm, r, [name(o), m?.usps[iBand] ?? 0, m?.ups[iBand] ?? 0, f(`B${r}+C${r}`), f(`IF(D${r}>0,B${r}/D${r},"")`)], [undefined, INT, INT, INT, PCT]);
    mixRow.set(o, r++);
  }
  const first = 6, last = r - 1, companyRow = r;
  put(cm, r, ["Company (all warehouses)", f(`SUM(B${first}:B${last})`), f(`SUM(C${first}:C${last})`), f(`B${r}+C${r}`), f(`IF(D${r}>0,B${r}/D${r},"")`)], [undefined, INT, INT, INT, PCT]);
  cm.getRow(r).font = { name: FONT, size: 10, bold: true };
  r += 2;
  let ownRow: number | null = null;
  if (b.carrier.source === "product" && b.carrier.shipments) {
    section(cm, r++, `This product's own shipments last month that we paid for (${MIN_OWN_SHIPMENTS} or more, so its own split is used for every warehouse)`, 12);
    header(cm, r++, ["", "USPS", "UPS", "Total", "USPS share"]);
    put(cm, r, ["This product", b.carrier.shipments.usps, b.carrier.shipments.ups, f(`B${r}+C${r}`), f(`IF(D${r}>0,B${r}/D${r},"")`)], [undefined, "0.0", "0.0", "0.0", PCT]);
    note(cm, r + 1, "UPS includes shipments not invoiced yet, counted at the product's checked prepaid share; collect / third-party shipments are left out.");
    ownRow = r;
    r += 3;
  }
  section(cm, r++, "USPS share used by this product, per warehouse", 12);
  header(cm, r++, ["Warehouse", "USPS share used", "Rule"]);
  const shareRef = new Map<string, string>();
  for (const o of used) {
    const mr = mixRow.get(o)!;
    let v: F, rule: string;
    if (mix.blend.carrierMethod === "cheapest") {
      v = f('""');
      rule = "Settings: cheapest carrier, so no carrier mix (each cell takes the cheaper carrier).";
    } else if (ownRow) {
      v = f(`E${ownRow}`);
      rule = "The product's own split (above).";
    } else {
      v = f(`IF(D${mr}>=${MIN_BAND_MIX_SHIPMENTS},E${mr},IF(D${companyRow}>=${MIN_BAND_MIX_SHIPMENTS},E${companyRow},""))`);
      rule = `The warehouse's split when it has ${MIN_BAND_MIX_SHIPMENTS}+ packages in the band, else the company's, else none (cheaper carrier).`;
    }
    put(cm, r, [name(o), v, rule], [undefined, PCT]);
    shareRef.set(o, ref(CM, `B${r}`));
    r++;
  }
  r++;
  section(cm, r++, `2. UPS surcharge ratio: UPS charges at ${WEIGHT_BANDS[jBand].label} (the band of the product's UPS billable weight, ${upsLb} lb)`, 12);
  put(cm, r, ["UPS surcharges on (Settings)", mix.blend.upsSurcharges], [], ["in"]);
  const onCell = `B${r++}`;
  put(cm, r, ["UPS quotes include fuel (Settings)", mix.blend.upsQuotesIncludeFuel], [], ["in"]);
  const fuelCell = `B${r++}`;
  put(cm, r, ["Band starts at (lb)", WEIGHT_BANDS[jBand].min], [INT], ["in"]);
  const minCell = `B${r++}`;
  note(cm, r++, `Bands starting at ${NO_UPS_SURCHARGE_FROM_LB} lb or more get no surcharge: their quotes already include additional handling. A band needs ${MIN_BAND_MIX_SHIPMENTS} UPS packages for its own ratio, else the warehouse's ratio at all weights. Capped at ${MAX_UPS_UPLIFT * 100}%.`);
  r++;
  header(cm, r++, ["Warehouse", "Charges for", "UPS packages", "Freight ($)", "Fuel ($)", "Residential ($)", "Handling by weight ($)", "Other ($)", "Covered by quotes ($)", "Not in quotes ($)", "Ratio"]);
  const ratioRef = new Map<string, string>();
  for (const o of used) {
    const c = mix.upsCharges?.[o];
    const rows: [string, typeof c | undefined][] = [["All weights", c], [WEIGHT_BANDS[jBand].label, c?.bands?.[jBand]]];
    const at: number[] = [];
    for (const [label, t] of rows) {
      put(
        cm,
        r,
        [name(o), label, t?.packages ?? 0, t?.freight ?? 0, t?.fuel ?? 0, t?.residential ?? 0, t?.weightHandling ?? 0, t?.other ?? 0, f(`D${r}+F${r}+G${r}+IF(${fuelCell},E${r},0)`), f(`H${r}+IF(${fuelCell},0,E${r})`), f(`IF(I${r}>0,MIN(${MAX_UPS_UPLIFT},MAX(0,J${r}/I${r})),0)`)],
        [undefined, undefined, INT, MONEY, MONEY, MONEY, MONEY, MONEY, MONEY, MONEY, PCT],
      );
      at.push(r++);
    }
    put(cm, r, [name(o), "Ratio used", undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, f(`IF(NOT(${onCell}),0,IF(${minCell}>=${NO_UPS_SURCHARGE_FROM_LB},0,IF(C${at[1]}>=${MIN_BAND_MIX_SHIPMENTS},K${at[1]},K${at[0]})))`)], [...Array(10).fill(undefined), PCT]);
    for (let col = 1; col <= 11; col++) style(cm.getCell(r, col), { bold: true, fmt: col === 11 ? PCT : undefined });
    ratioRef.set(o, ref(CM, `K${r}`));
    r += 2;
  }

  // ── Inputs ──
  const ip = ws.Inputs;
  title(ip, "Inputs: warehouse split, zone mix, and per-warehouse factors", "Blue = an input (counts from Mango or the cost report); black = worked out here; green = taken from another tab. Every share below starts from its counts.");
  ip.columns = [{ width: 24 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 52 }];
  const allCodes = s.origins.map((o) => o.code);
  // every warehouse in the cost report (the company totals count them all), ours first
  const reportCodes = [...allCodes, ...Object.keys(mix.originCounts ?? {}).filter((o) => !allCodes.includes(o))];
  const period = `${mix.dateFrom?.slice(0, 10) ?? "?"} to ${mix.dateTo?.slice(0, 10) ?? "?"}`;
  const filterNote = mix.filter?.applied ? ` Only the channels ticked in Settings count (${mix.filter.include.join(", ")}).` : "";

  section(ip, 4, "1. Which warehouse ships the orders (warehouse split)", 11);
  note(ip, 5, `Rule used: ${b.label}.`);
  header(ip, 6, ["Warehouse", "Shipments placed last month", "Collect / third party (−)", "UPS not invoiced yet", "Prepaid share for those", "Our shipments", "Stock on hand", "Cost report packages", "Company split", "Share used", "How"]);
  const wFirst = 7, wLast = 6 + allCodes.length;
  const rateRow = wLast + 1;
  const shareAt = new Map<string, string>();
  const tie = b.basis === "stock-both" && Object.keys(b.shares).length > 1;
  r = wFirst;
  for (const o of allCodes) {
    const how =
      b.basis === "shipments" || b.basis === "few-shipments"
        ? f(`IF(SUM(F${wFirst}:F${wLast})>0,F${r}/SUM(F${wFirst}:F${wLast}),0)`)
        : b.basis === "stock-one"
          ? f(`IF(G${r}>0,1,0)`)
          : b.basis === "stock-both" && !tie
            ? f(`IF(G${r}=MAX(G${wFirst}:G${wLast}),1,0)`)
            : f(`IF(I${r}>0,I${r}/SUM(I${wFirst}:I${wLast}),0)`);
    const why =
      b.basis === "shipments" || b.basis === "few-shipments"
        ? "Its shipments ÷ all of the product's shipments we paid for"
        : b.basis === "stock-one"
          ? "Only warehouse with stock"
          : b.basis === "stock-both" && !tie
            ? "The warehouse with the most stock ships"
            : "The company's split";
    put(
      ip,
      r,
      [name(o), inv?.shipments?.[o] ?? 0, inv?.collectShipments?.[o] ?? 0, inv?.pendingShipments?.[o] ?? 0, f(`$E$${rateRow}`), f(`MAX(0,B${r}-C${r}-D${r}*(1-E${r}))`), inv?.stock[o]?.onHand ?? 0, undefined, f(`IF(SUM(H${wFirst}:H${wLast})>0,H${r}/SUM(H${wFirst}:H${wLast}),0)`), how, why],
      [undefined, INT, INT, INT, PCT, "0.##", INT, INT, PCT, PCT],
    );
    shareAt.set(o, ref("Inputs", `J${r}`));
    r++;
  }
  // the prepaid share applied to UPS shipments not invoiced yet: from the product's UPS shipments whose payer is known
  const sc = inv?.shipmentCarriers ?? {};
  put(ip, r, ["UPS, payer known", sc.UPS ?? 0, sc["UPS collect"] ?? 0, undefined, f(`IF(B${r}+C${r}>0,B${r}/(B${r}+C${r}),1)`)], [undefined, INT, INT, undefined, PCT]);
  note(ip, r, "← prepaid, collect: the prepaid share", 6);
  r++;
  note(ip, r++, `Our shipments = placed − collect / third party − UPS not invoiced × (1 − prepaid share)${b.basis === "shipments" || b.basis === "few-shipments" ? "; they're listed one by one on the Shipments tab" : ""}.${filterNote ? " Counted channels only." : ""} The product's own split is used with ${MIN_OWN_SHIPMENTS} or more; otherwise where it's stocked; otherwise the company's split.`);
  note(ip, r++, `Cost report packages: our prepaid packages from each warehouse to zones 2–8, ${period} (the totals of part 2).${filterNote}`);
  r++;

  section(ip, r++, `2. Where the orders go: each warehouse's prepaid packages per zone in the cost report (${period})`, 11);
  header(ip, r++, ["Warehouse", "Zone 2", "Zone 3", "Zone 4", "Zone 5", "Zone 6", "Zone 7", "Zone 8", "Total"]);
  const zc = mix.zoneCounts ?? {};
  const cntRow = new Map<string, number>();
  for (const o of reportCodes) {
    put(ip, r, [name(o), ...[2, 3, 4, 5, 6, 7, 8].map((zz) => zc[o]?.[zz] ?? 0), f(`SUM(B${r}:H${r})`)], [undefined, ...Array(8).fill(INT)]);
    cntRow.set(o, r++);
  }
  r++;
  header(ip, r++, ["Zone mix", "Zone 2", "Zone 3", "Zone 4", "Zone 5", "Zone 6", "Zone 7", "Zone 8", "Total"]);
  const zoneAt = new Map<string, string>();
  for (const o of allCodes) {
    const c = cntRow.get(o)!;
    put(ip, r, [name(o), ...["B", "C", "D", "E", "F", "G", "H"].map((col) => f(`IF($I$${c}>0,${col}${c}/$I$${c},0)`)), f(`SUM(B${r}:H${r})`)], [undefined, ...Array(8).fill(PCT)]);
    [2, 3, 4, 5, 6, 7, 8].forEach((zz, k) => zoneAt.set(`${o}|${zz}`, ref("Inputs", `${String.fromCharCode(66 + k)}${r}`)));
    r++;
  }
  note(ip, r++, `Zone mix = the warehouse's packages to the zone ÷ its packages to zones 2–8. It covers packages of every weight, not only this product's.${filterNote}`);
  // part 1's "Cost report packages" are part 2's totals
  allCodes.forEach((o, k) => put(ip, wFirst + k, [undefined, undefined, undefined, undefined, undefined, undefined, undefined, f(`I${cntRow.get(o)}`)], [...Array(7).fill(undefined), INT]));
  r++;

  section(ip, r++, "3. Per warehouse: home vs business, carrier split and UPS surcharges", 11);
  header(ip, r++, ["Warehouse", "UPS to homes", "UPS to businesses", "UPS packages", "Own share", "Residential share used", "USPS share used", "UPS surcharge ratio", "", "", "Where from"]);
  const rc = mix.resCounts ?? {};
  const resFirst = r, resLast = r + reportCodes.length - 1, resCompany = resLast + 1;
  const resAt = new Map<string, string>(), uspsAt = new Map<string, string>(), upliftAt = new Map<string, string>();
  for (const o of reportCodes) {
    const isUsed = used.includes(o);
    put(
      ip,
      r,
      [
        name(o),
        rc[o]?.res ?? 0,
        rc[o]?.com ?? 0,
        f(`B${r}+C${r}`),
        f(`IF(D${r}>0,B${r}/D${r},"")`),
        f(`IF(I${cntRow.get(o)}=0,0.5,IF(D${r}>=${MIN_ORIGIN_SHIPMENTS_FOR_RES_SHARE},E${r},E${resCompany}))`),
        isUsed ? f(shareRef.get(o)!) : undefined,
        isUsed ? f(ratioRef.get(o)!) : undefined,
        undefined,
        undefined,
        isUsed ? "USPS share and surcharge ratio: Carrier mix & surcharges tab." : "",
      ],
      [undefined, INT, INT, INT, PCT, PCT, PCT, PCT],
    );
    resAt.set(o, ref("Inputs", `F${r}`));
    if (isUsed) {
      uspsAt.set(o, ref("Inputs", `G${r}`));
      upliftAt.set(o, ref("Inputs", `H${r}`));
    }
    r++;
  }
  put(ip, r, ["Company (all warehouses)", f(`SUM(B${resFirst}:B${resLast})`), f(`SUM(C${resFirst}:C${resLast})`), f(`B${r}+C${r}`), f(`IF(D${r}>0,B${r}/D${r},0.5)`)], [undefined, INT, INT, INT, PCT]);
  for (let col = 1; col <= 5; col++) ip.getCell(r, col).font = { name: FONT, size: 10, bold: true };
  r++;
  note(ip, r++, `Residential share: the warehouse's UPS packages to homes ÷ its UPS packages (zones 2–8, ${period}), when it has ${MIN_ORIGIN_SHIPMENTS_FOR_RES_SHARE} or more; otherwise the company's. A warehouse with no packages in the report gets 50%.${filterNote}`);
  note(ip, r++, "USPS share used and UPS surcharge ratio: worked out on the Carrier mix & surcharges tab, from the package counts and UPS charges at this product's weight.");
  r++;

  // USPS nonstandard fees: one length fee (over 22" up to 30", or over 30") plus a volume fee over 2 cubic feet
  section(ip, r++, "4. USPS nonstandard fees: in live USPS quotes already, added to rate-chart prices (Settings → Blended cost method)", 11);
  const fees = { ...USPS_NONSTANDARD_DEFAULTS, ...mix.blend.uspsNonstandard };
  const box = uspsNonstandardFee(item.dims, { ...fees, enabled: true });
  const feeRow = (label: string, v: ExcelJS.CellValue | F, fmt: string, how: string) => {
    put(ip, r, [label, v], [undefined, fmt]);
    note(ip, r, how, 3);
    return r++;
  };
  const longRow = feeRow("Longest side (in.)", box.longest ?? "", "0.00", "From the box size.");
  const volRow = feeRow("Volume (in³)", box.volume ?? "", "#,##0.00", "Length × width × height, not rounded.");
  const onRow = feeRow("Fees on", fees.enabled ? 1 : 0, "0", "1 = on, 0 = off (Settings).");
  const l22Row = feeRow(`Longest side over ${USPS_NONSTANDARD_LENGTH_IN}" up to ${USPS_NONSTANDARD_LONG_IN}" ($)`, fees.length22, MONEY, "USPS Ground Advantage nonstandard length fee.");
  const l30Row = feeRow(`Longest side over ${USPS_NONSTANDARD_LONG_IN}" ($)`, fees.length30, MONEY, "Charged instead of the one above.");
  const volFeeRow = feeRow("Over 2 cubic feet, 3,456 in³ ($)", fees.volume, MONEY, "Charged as well as a length fee.");
  const feeTotalRow = feeRow(
    "USPS nonstandard fee ($)",
    f(`IF(AND(B${onRow}=1,ISNUMBER(B${longRow})),IF(B${longRow}>${USPS_NONSTANDARD_LONG_IN},B${l30Row},IF(B${longRow}>${USPS_NONSTANDARD_LENGTH_IN},B${l22Row},0))+IF(B${volRow}>${USPS_NONSTANDARD_VOLUME_CUBIC_IN},B${volFeeRow},0),0)`),
    MONEY,
    "Live USPS quotes already include it (Endicia prices the box); it's added on the Calculation tab only to USPS prices from the rate chart. No box size means no fee.",
  );
  const uspsFeeAt = ref("Inputs", `B${feeTotalRow}`);
  // live USPS quotes already include the fee (Endicia prices the box); only a rate-chart price gets it added
  const uspsWithFee = (k: string) => `IF(ISNUMBER(${liveAt.get(k)}),${quoteAt.get(k)},IF(ISNUMBER(${quoteAt.get(k)}),${quoteAt.get(k)}+${uspsFeeAt},""))`;

  // ── Calculation ──
  const ca = ws.Calculation;
  title(ca, "Calculation: one row per warehouse and zone", "Weight = warehouse share × zone share. Cell price = USPS share × USPS + (1 − USPS share) × UPS, UPS being the home/business blend raised by the surcharge ratio. With no USPS share, each address type takes the cheaper carrier.");
  ca.columns = [{ width: 18 }, { width: 6 }, { width: 10 }, { width: 10 }, { width: 10 }, { width: 11 }, { width: 11 }, { width: 11 }, { width: 10 }, { width: 10 }, { width: 10 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 10 }, { width: 12 }, { width: 12 }];
  header(ca, 4, [
    "Warehouse",
    "Zone",
    "Warehouse share",
    "Zone share",
    "Weight",
    "USPS ($)",
    "UPS commercial ($)",
    "UPS residential ($)",
    "UPS surcharge ratio",
    "Residential share",
    "USPS share",
    "UPS commercial + surcharge ($)",
    "UPS residential + surcharge ($)",
    "UPS blended ($)",
    "Cheapest for a home ($)",
    "Cheapest for a business ($)",
    "Cell price ($)",
    "Priced weight",
    "Weight × price ($)",
    "App's cell price ($)",
  ]);
  r = 5;
  for (const c of b.cells) {
    const p = (svc: string) => {
      const a = quoteAt.get(`${c.origin}|${c.zone}|${svc}`);
      return a ? f(a) : undefined;
    };
    put(
      ca,
      r,
      [
        name(c.origin),
        c.zone,
        f(shareAt.get(c.origin)!),
        f(zoneAt.get(`${c.origin}|${c.zone}`) ?? "0"),
        f(`C${r}*D${r}`),
        quoteAt.has(`${c.origin}|${c.zone}|GROUND_ADVANTAGE`) ? f(uspsWithFee(`${c.origin}|${c.zone}|GROUND_ADVANTAGE`)) : undefined,
        p("GROUND_COM"),
        p("GROUND_RES"),
        f(upliftAt.get(c.origin)!),
        f(resAt.get(c.origin)!),
        f(uspsAt.get(c.origin)!),
        f(`IF(ISNUMBER(G${r}),G${r}*(1+I${r}),"")`),
        f(`IF(ISNUMBER(H${r}),H${r}*(1+I${r}),"")`),
        f(mixOf(`J${r}`, `M${r}`, `L${r}`)),
        f(minOf(`F${r}`, `M${r}`)),
        f(minOf(`F${r}`, `L${r}`)),
        f(`IF(ISNUMBER(K${r}),${mixOf(`K${r}`, `F${r}`, `N${r}`)},${mixOf(`J${r}`, `O${r}`, `P${r}`)})`),
        f(`IF(ISNUMBER(Q${r}),E${r},0)`),
        f(`IF(ISNUMBER(Q${r}),E${r}*Q${r},0)`),
        c.cost ?? "",
      ],
      [undefined, undefined, PCT, PCT, "0.0000", MONEY, MONEY, MONEY, PCT, PCT, PCT, MONEY, MONEY, MONEY, MONEY, MONEY, MONEY, "0.0000", MONEY4, MONEY],
      ["text", "text", undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, "in"],
    );
    r++;
  }
  const cLast = r - 1;
  put(ca, r, ["Total", undefined, undefined, undefined, f(`SUM(E5:E${cLast})`), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, f(`SUM(R5:R${cLast})`), f(`SUM(S5:S${cLast})`)], [undefined, undefined, undefined, undefined, "0.0000", ...Array(12).fill(undefined), "0.0000", MONEY4]);
  ca.getRow(r).font = { name: FONT, size: 10, bold: true };
  const totalRow = r;
  r += 2;
  put(ca, r, ["Carrier cost (Σ weight × price ÷ Σ priced weight)", undefined, undefined, undefined, undefined, undefined, f(`IF(R${totalRow}>0,S${totalRow}/R${totalRow},"")`)], [undefined, undefined, undefined, undefined, undefined, undefined, MONEY4]);
  ca.mergeCells(r, 1, r, 6);
  style(ca.getCell(r, 1), { bold: true });
  const carrierAt = ref("Calculation", `G${r}`);
  r++;
  put(ca, r, ["Share of the weighting with a price (coverage)", undefined, undefined, undefined, undefined, undefined, f(`IF(E${totalRow}>0,R${totalRow}/E${totalRow},0)`)], [undefined, undefined, undefined, undefined, undefined, undefined, PCT]);
  ca.mergeCells(r, 1, r, 6);
  const coverageAt = ref("Calculation", `G${r}`);
  r++;
  note(ca, r + 1, "A cell with no price on either carrier is left out and the rest scaled back up; under 80% coverage the app flags the cost as incomplete. Columns O and P are used only when there is no USPS share (cheapest-carrier setting, or no packages at that weight).");
  ca.views = [{ state: "frozen", ySplit: 4, xSplit: 2, showGridLines: false }];
  const priceRange = ref("Calculation", `Q5:Q${cLast}`);

  // ── Expedited credit ──
  const ex = ws["Expedited credit"];
  const EX = "Expedited credit";
  title(ex, "Expedited credit: what customers paid to expedite, per shipment", `Settings → Blended cost method → Shipments the customer paid to expedite: ${method === "net" ? "Net of customer payment" : method === "full" ? "Full cost" : "Leave them out"}.`);
  ex.columns = [{ width: 24 }, { width: 18 }, { width: 14 }, { width: 22 }, { width: 14 }, { width: 16 }, { width: 14 }, { width: 50 }];
  let creditAt: string;
  r = 4;
  if (method !== "net") {
    put(ex, r, ["Credit per shipment", 0], [undefined, MONEY], ["text", "in"]);
    creditAt = ref(EX, `B${r}`);
    note(ex, r + 1, method === "full" ? "Full cost: expedited packages count like any order and nothing comes off." : "Leave them out: expedited packages are left out of the carrier mix and the reality check; nothing comes off.");
  } else {
    // the warehouse rate (rule 3, and the fallback for a channel not in the cost report)
    section(ex, r++, `Warehouse rate: what customers paid per package at ${WEIGHT_BANDS[iBand].label}, all counted channels`, 8);
    header(ex, r++, ["Warehouse", "Warehouse share", "Packages in band", "Customers paid in band ($)", "Company packages", "Company paid ($)", "Rate per package ($)", "Rule"]);
    const companyN = Object.values(mix.carrierMix).reduce((a, m) => a + m.ups[iBand] + m.usps[iBand], 0);
    const companyPaid = Object.values(mix.customerPaid ?? {}).reduce((a, p) => a + (p[iBand] ?? 0), 0);
    const whRate = new Map<string, string>();
    const whFirst = r;
    for (const o of used) {
      const n = (mix.carrierMix[o]?.ups[iBand] ?? 0) + (mix.carrierMix[o]?.usps[iBand] ?? 0);
      put(ex, r, [name(o), f(shareAt.get(o)!), n, Math.round((mix.customerPaid?.[o]?.[iBand] ?? 0) * 100) / 100, companyN, Math.round(companyPaid * 100) / 100, f(`IF(C${r}>=${MIN_BAND_MIX_SHIPMENTS},D${r}/C${r},IF(E${r}>0,F${r}/E${r},0))`), `The warehouse's band with ${MIN_BAND_MIX_SHIPMENTS}+ packages, else the company's`], [undefined, PCT, INT, MONEY, INT, MONEY, MONEY4]);
      whRate.set(o, `G${r}`);
      r++;
    }
    const whLast = r - 1;
    put(ex, r, ["Warehouse rate for this product", undefined, undefined, undefined, undefined, undefined, f(`IF(SUM(B${whFirst}:B${whLast})>0,SUMPRODUCT(B${whFirst}:B${whLast},G${whFirst}:G${whLast})/SUM(B${whFirst}:B${whLast}),0)`)], [...Array(6).fill(undefined), MONEY4]);
    style(ex.getCell(r, 1), { bold: true });
    const whCredit = `G${r}`;
    r += 2;

    const e = b.expedited;
    if (e.source === "product") {
      section(ex, r++, `Rule 1: the product's own shipments in a cost report (${MIN_OWN_SHIPMENTS} or more)`, 8);
      put(ex, r, ["Customers paid to expedite them ($)", e.paid ?? 0], [undefined, MONEY], ["text", "in"]);
      put(ex, r + 1, ["Its shipments in a cost report", e.shipments ?? 0], [undefined, INT], ["text", "in"]);
      put(ex, r + 2, ["Credit per shipment", f(`ROUND(B${r}/B${r + 1},2)`)], [undefined, MONEY]);
      creditAt = ref(EX, `B${r + 2}`);
      r += 4;
    } else if (e.source === "channels") {
      section(ex, r++, "Rule 2: by the product's channels last month (each channel's share × what its customers paid per package)", 8);
      header(ex, r++, ["Channel", "Warehouse", "Warehouse share", "Level used", "Packages", "Customers paid ($)", "Rate per package ($)", ""]);
      const rateRows = new Map<string, number[]>();
      for (const ch of e.channels ?? []) {
        for (const o of used) {
          const d = channelPaidDetail(mix, ch.name, o, carrierLb);
          const level = !d ? "Not in the cost report: warehouse rate" : d.level === "warehouse" ? `This warehouse, ${WEIGHT_BANDS[iBand].label}` : d.level === "band" ? `All warehouses, ${WEIGHT_BANDS[iBand].label}` : "All of the channel's packages";
          put(ex, r, [ch.name, name(o), f(shareAt.get(o)!), level, d ? d.n : undefined, d ? Math.round(d.paid * 100) / 100 : undefined, d ? f(`F${r}/E${r}`) : f(whRate.get(o)!)], [undefined, undefined, PCT, undefined, INT, MONEY, MONEY4]);
          rateRows.set(ch.name, [...(rateRows.get(ch.name) ?? []), r]);
          r++;
        }
      }
      note(ex, r++, `Level: a channel's packages at this warehouse and band when it has ${MIN_BAND_MIX_SHIPMENTS}+, else its packages in the band at any warehouse (${MIN_BAND_MIX_SHIPMENTS}+), else all of its packages.`);
      r++;
      header(ex, r++, ["Channel", "Shipments last month", "Share", "Rate per package ($)", "Share × rate ($)"]);
      const chFirst = r;
      const chLast = chFirst + (e.channels ?? []).length - 1;
      for (const ch of e.channels ?? []) {
        const rows = rateRows.get(ch.name) ?? [];
        put(ex, r, [ch.name, ch.shipments, f(`B${r}/SUM(B${chFirst}:B${chLast})`), f(rows.length ? `(${rows.map((x) => `C${x}*G${x}`).join("+")})/(${rows.map((x) => `C${x}`).join("+")})` : "0"), f(`C${r}*D${r}`)], [undefined, INT, PCT, MONEY4, MONEY4]);
        r++;
      }
      put(ex, r, ["Credit per shipment", undefined, undefined, undefined, f(`ROUND(SUM(E${chFirst}:E${chLast}),2)`)], [...Array(4).fill(undefined), MONEY]);
      style(ex.getCell(r, 1), { bold: true });
      creditAt = ref(EX, `E${r}`);
      note(ex, r + 1, "Shipments: the product's shipments last month in counted channels (not collect; placed in a warehouse or not), by the cost report's channel for the tracking number, else the channel paired with its Mango marketplace.");
      r += 3;
    } else {
      put(ex, r, ["Credit per shipment (rule 3: the warehouse rate)", f(`ROUND(${whCredit},2)`)], [undefined, MONEY]);
      style(ex.getCell(r, 1), { bold: true });
      creditAt = ref(EX, `B${r}`);
      note(ex, r + 1, "Neither enough of the product's own shipments in a cost report nor any shipment with a channel: the warehouse rate above is used.");
      r += 3;
    }
    note(ex, r, `Order of the rules: 1. the product's own shipments in a cost report (${MIN_OWN_SHIPMENTS}+); 2. its channels last month; 3. its warehouses' packages at its weight. Used here: ${e.source === "product" ? "rule 1" : e.source === "channels" ? "rule 2" : "rule 3"}.`);
  }

  // ── Summary ──
  const su = ws.Summary;
  su.columns = [{ width: 52 }, { width: 18 }, { width: 90 }];
  title(su, `${item.partNumber}${item.name ? ` · ${item.name}` : ""}: blended shipping cost, worked out`, `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC. Quotes: ${item.mode} run of ${item.quotedAt.slice(0, 10)}. Cost report: ${mix.dateFrom?.slice(0, 10) ?? "?"} to ${mix.dateTo?.slice(0, 10) ?? "?"}. Mango inventory read: ${inv?.fetchedAt?.slice(0, 16).replace("T", " ") ?? "never"}.`);
  section(su, 4, "Result", 3);
  r = 5;
  const line = (label: string, v: ExcelJS.CellValue | F, fmt: string | undefined, how: string, kind?: "in" | "link" | "calc") => {
    put(su, r, [label, v, how], [undefined, fmt], ["text", kind, "text"]);
    style(su.getCell(r, 3), { color: GRAY, wrap: true });
    return `B${r++}`;
  };
  const carrierCell = line("Carrier cost per unit", f(`ROUND(${carrierAt},2)`), MONEY, "Σ (warehouse share × zone share × cell price) ÷ the weighting that has a price. See Calculation.");
  const creditCell = line("Less: customers paid to expedite", f(creditAt), MONEY, "See Expedited credit.");
  const blendCell = line("Blended cost per unit", f(`MAX(0,ROUND(${carrierCell}-${creditCell},2))`), MONEY, "Carrier cost − expedited credit, never below $0. This is the figure on the Products page and pushed to Salsify.");
  for (const col of [1, 2]) style(su.getCell(r - 1, col), { bold: true, size: 12, fill: RESULT_FILL, fmt: col === 2 ? MONEY : undefined });
  const appCell = line("Blended cost shown in the app", b.cost, MONEY, "As the app worked it out when this file was made.", "in");
  line("Check", f(`IF(ABS(${blendCell}-${appCell})<0.005,"Matches the app","Differs from the app by "&TEXT(${blendCell}-${appCell},"$0.00"))`), undefined, "If this ever differs, the workbook and the app disagree on a step: please report it.");
  line("Range: nearest zone", f(`MAX(0,ROUND(MIN(${priceRange})-${creditCell},2))`), MONEY, "The cheapest cell, less the expedited credit.");
  line("Range: furthest zone", f(`MAX(0,ROUND(MAX(${priceRange})-${creditCell},2))`), MONEY, "The most expensive cell, less the expedited credit.");
  line("Coverage", f(coverageAt), PCT, "Share of the weighting with a price. Under 80% the app flags the cost as incomplete.");
  r++;
  section(su, r++, "Product", 3);
  line("Part number", item.partNumber, undefined, "");
  line("Name", item.name ?? "", undefined, "");
  line("Weight (lb)", item.weight ?? "", "0.00", "");
  line("Box (in.)", item.dims ? `${item.dims.length} × ${item.dims.width} × ${item.dims.height}` : "", undefined, item.sizeSource === "fallback" ? "From the UPC values (no packaged dimensions)." : "");
  line("UPS billable weight (lb)", item.upsBillable ?? "", "0.00", "Each side rounded up to a whole inch, whole pounds, dimensional weight if larger. Picks the UPS surcharge band.");
  line("USPS billable weight (lb)", item.uspsBillable ?? "", "0.00", "Picks the carrier-mix band (the package's real weight class).");
  line("USPS nonstandard fee", f(uspsFeeAt), MONEY, "Longest side over 22\" or 30\", or over 2 cubic feet. Already in live USPS quotes; added only to rate-chart prices (Inputs, part 4).");
  r++;
  section(su, r++, "Settings used", 3);
  line("Carrier choice", mix.blend.carrierMethod === "actual-mix" ? "Our actual carrier mix" : "Cheapest carrier", undefined, "");
  line("UPS surcharges", mix.blend.upsSurcharges ? "On" : "Off", undefined, mix.blend.upsQuotesIncludeFuel ? "UPS quotes include fuel." : "Fuel is added from the cost report.");
  line("Expedited shipments", method === "net" ? "Net of customer payment" : method === "full" ? "Full cost" : "Leave them out", undefined, "");
  const set = includedChannels(mix.blend.channels);
  line("Channel filter", set ? (mix.filter?.applied ? "On" : "On, not applied") : "Off", undefined, set ? `${mix.blend.channels?.include.join(", ")}${mix.filter ? ` (${mix.filter.kept.toLocaleString()} of ${mix.filter.total.toLocaleString()} packages)` : ""}` : "Every prepaid package counts.");
  r++;
  section(su, r++, "How the number is built (each step has its tab)", 3);
  const steps: [string, string][] = [
    ["1. A price for every warehouse, zone and service", "Quotes: the live quote for this product's weight and box, else the rate chart."],
    ["2. Which warehouse ships the orders", `Inputs, part 1: from the product's shipment counts, its stock, or the cost report's packages per warehouse. ${b.label}.`],
    ["3. Where the orders go", "Inputs, part 2: each warehouse's packages per zone in the cost report, and the zone mix worked out from them."],
    ["4. Home or business", "Inputs, part 3: the warehouse's UPS packages to homes and to businesses, and the share worked out from them."],
    ["5. Which carrier", "Carrier mix & surcharges, part 1: the USPS share at this weight."],
    ["6. UPS surcharges a quote can't see", "Carrier mix & surcharges, part 2: the ratio added to UPS prices."],
    ["7. Putting it together", "Calculation: a price per warehouse and zone, weighted and averaged."],
    ["8. What customers paid to expedite", "Expedited credit."],
  ];
  for (const [a, c] of steps) line(a, "", undefined, c);
  note(su, r + 1, "Blue = an input from Mango, the cost report or Settings; black = a formula; green = a formula that takes a value from another tab. Every formula recalculates if you change an input.");

  // ── Shipments ──
  const sh = ws.Shipments;
  title(
    sh,
    drill.product.period ? `This product's shipments (cost report ${drill.product.period}, plus newer ones from Mango)` : "This product's shipments last month (Mango)",
    drill.product.period
      ? "Every box of the cost report's orders with this product (items from the export, else Mango's order search), plus the inventory page's shipments after the report and collect ones. They drive the warehouse split, the product's own carrier split and the expedited credit."
      : "With what each cost from the newest cost report that has its tracking number. They drive the warehouse split, the product's own carrier split and the expedited credit.",
  );
  sh.columns = [{ width: 11 }, { width: 18 }, { width: 18 }, { width: 16 }, { width: 24 }, { width: 16 }, { width: 10 }, { width: 34 }, { width: 6 }, { width: 6 }, { width: 9 }, { width: 10 }, { width: 14 }, { width: 30 }, { width: 18 }];
  header(sh, 4, ["Shipped", "Channel", "Customer PO", "SO", "Tracking", "Warehouse", "Carrier", "How it counted", "Qty", "Zone", "Billed lb", "Paid ($)", "Customer paid to expedite ($)", "Other items in the order", "Source"]);
  r = 5;
  const SOURCE: Record<string, string> = { report: "Cost report", search: "Mango order search", inventory: "Mango inventory page" };
  for (const x of drill.product.shipments) {
    put(sh, r++, [x.shipDate?.slice(0, 10) || x.orderDate?.slice(0, 10) || "", x.channel ?? "", x.po ?? "", x.so ?? "", x.tracking, x.origin ? name(x.origin) : "", x.kind?.startsWith("UPS") ? "UPS" : (x.kind ?? x.carrier ?? ""), COUNTED[x.counted], x.qty ?? undefined, x.zone ?? undefined, x.billedWeight ?? undefined, x.paid ?? undefined, x.customerFreight ?? undefined, x.otherItems.join(", "), SOURCE[x.source ?? "inventory"]], [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, INT, undefined, "0.00", MONEY, MONEY], Array(15).fill("text"));
  }
  if (!drill.product.shipments.length) note(sh, 5, "No shipments last month.");
  const withFee = drill.product.shipments.filter((x) => x.uspsFee);
  if (withFee.length) note(sh, r + 1, `Paid on USPS shipments includes the $${withFee[0].uspsFee!.toFixed(2)} USPS nonstandard fee for this box: Mango's label cost doesn't include it.`);
  sh.views = [{ state: "frozen", ySplit: 4, showGridLines: false }];

  // ── Packages by channel ──
  const pc = ws["Packages by channel"];
  title(pc, `Our packages at ${WEIGHT_BANDS[iBand].label} in the cost report, by channel`, "The packages behind each warehouse's carrier mix and expedited rate at this product's weight. Channels the filter doesn't count are listed for reference.");
  pc.columns = [{ width: 18 }, { width: 26 }, { width: 10 }, { width: 10 }, { width: 10 }, { width: 12 }, { width: 14 }, { width: 14 }, { width: 18 }];
  header(pc, 4, ["Warehouse", "Channel", "Counted", "USPS", "UPS", "USPS share", "Avg paid USPS ($)", "Avg paid UPS ($)", "Customers paid to expedite / pkg ($)"]);
  r = 5;
  for (const w of drill.warehouses) {
    for (const c of w.byChannel) {
      put(pc, r, [w.name, c.channel, c.counted ? "Yes" : "No", c.usps, c.ups, f(`IF(D${r}+E${r}>0,D${r}/(D${r}+E${r}),"")`), c.uspsPaid ?? undefined, c.upsPaid ?? undefined, c.customerPaid ?? undefined], [undefined, undefined, undefined, INT, INT, PCT, MONEY, MONEY, MONEY]);
      if (!c.counted) for (let col = 1; col <= 9; col++) pc.getCell(r, col).font = { name: FONT, size: 10, color: { argb: GRAY } };
      r++;
    }
  }
  pc.views = [{ state: "frozen", ySplit: 4, showGridLines: false }];

  // ── Methodology ──
  const me = ws.Methodology;
  me.columns = [{ width: 130 }];
  title(me, "Methodology: how the blended cost is worked out");
  const text: [string, boolean][] = [
    ["What it is", true],
    ["One expected shipping cost per unit for a product, averaged over where its orders really come from and go to, and over the carriers we really use. Prices come from the carriers; every weight applied to them comes from our own shipping (the newest processed cost report and Mango).", false],
    ["Blended cost = Σ over warehouses ( warehouse share × Σ over zones 2–8 ( zone share × cell price ) ) ÷ the weighting that has a price, less what customers paid to expedite.", false],
    ["1. Prices", true],
    ["Each warehouse is quoted to one ZIP per zone (2–8) for USPS Ground Advantage, UPS Ground commercial and UPS Ground residential, at the product's weight and box. A failed live quote falls back to the rate chart's price for that weight.", false],
    ["2. Warehouse split", true],
    [`From the product's own shipments last month that we paid for (Mango), when there are ${MIN_OWN_SHIPMENTS} or more: collect / third-party UPS shipments are left out, and UPS not invoiced yet counts at the product's checked prepaid share. Otherwise: stocked in one warehouse → 100% there; stocked in both → the warehouse with most of the stock (equal stock → the company's split); no data → the company's split from the cost report. With the channel filter on, only shipments in ticked channels count.`, false],
    ["3. Zone mix", true],
    ["Each warehouse's share of its prepaid packages per zone in the cost report (its own mix, packages of every weight, not the product's). The Inputs tab lists the package counts and works the shares out from them. A product stocked in only one warehouse is assumed to ship every order from there using that warehouse's usual mix, which may understate its cost.", false],
    ["4. Residential share", true],
    ["The share of the warehouse's UPS packages (zones 2–8) that went to homes; warehouses with fewer than 50 UPS packages use the company's share. The Inputs tab lists the counts. UPS = residential share × residential price + (1 − share) × commercial price.", false],
    ["5. Carrier mix", true],
    [`Settings "Our actual carrier mix": the USPS share is the product's own split when it had ${MIN_OWN_SHIPMENTS}+ shipments we paid for; otherwise the warehouse's share of USPS packages in the product's weight band (by its USPS billable weight), with ${MIN_BAND_MIX_SHIPMENTS}+ packages, else the company's for the band, else none. With no USPS share (or the "Cheapest carrier" setting), each address type takes the cheaper carrier. Cell price = USPS share × USPS + (1 − USPS share) × UPS.`, false],
    ["6. UPS surcharges", true],
    [`UPS prices are raised by the warehouse's surcharge ratio: charges quotes leave out (delivery area, size-based handling, address corrections; fuel too if quotes exclude it) ÷ what quotes cover (freight, residential, handling by weight, fuel). Per weight band of the UPS billable weight when the band has ${MIN_BAND_MIX_SHIPMENTS}+ UPS packages, else the warehouse's overall ratio; none from ${NO_UPS_SURCHARGE_FROM_LB} lb; capped at ${MAX_UPS_UPLIFT * 100}%.`, false],
    ["7. Weighting", true],
    ["Each cell is weighted by warehouse share × zone share. A cell with no price on either carrier is left out and the rest scaled back to 100%; under 80% coverage the cost is flagged incomplete. The carrier cost is rounded to the cent.", false],
    ["8. Expedited credit (Settings: Net of customer payment)", true],
    [`We ship free by default; a freight amount over $0 on an order means the customer paid to expedite it. With "Net", what customers paid per shipment comes off: (1) from the product's own shipments in a cost report when it has ${MIN_OWN_SHIPMENTS}+; else (2) by its channels last month, each channel's share × what that channel's customers paid per package at the product's weight; else (3) the warehouse's packages at its weight. "Full cost" takes nothing off; "Leave them out" drops expedited packages from the carrier mix and the reality check instead.`, false],
    ["How the method is checked", true],
    ["The reality check on the Products page compares, per weight band, what this method predicts for the cost report's own packages with what we actually paid. Within 10% on average is the bar for ROI use. The full write-up is in the portal's help: Shipping Rates Generator, methodology & calculations.", false],
    ["Known limits", true],
    ["One ZIP per zone stands in for the zone. Surcharges are one ratio per warehouse and band (a big box or a remote address pays more than average). USPS cubic pricing isn't modelled. The carrier mix is the warehouse's habit at a weight, not this product's, unless it has enough shipments of its own.", false],
  ];
  r = 3;
  for (const [t, head] of text) {
    const c = me.getCell(r, 1);
    c.value = t;
    style(c, head ? { bold: true, size: 11, fill: SECTION_FILL } : { wrap: true });
    if (!head) me.getRow(r).height = Math.max(15, Math.ceil(t.length / 150) * 14);
    r++;
    if (!head) r++;
  }

  for (const w of Object.values(ws)) w.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  const fileName = `blended-cost-${item.partNumber.replace(/[^A-Za-z0-9._-]+/g, "_")}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  return { buf: Buffer.from(await wb.xlsx.writeBuffer()), fileName };
}
