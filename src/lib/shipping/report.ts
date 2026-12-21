import { Readable } from "node:stream";
import ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSetting, type ShippingRatesSettings } from "@/lib/settings";
import { cityPoint, distanceMiles, estimateZone, fitZoneBands, nearestZip, NON_CONTIGUOUS, zipPoint, type ZoneBands } from "@/lib/shipping/geo";
import { upsTier, uspsTier } from "@/lib/shipping/weights";
import { normChannel, packageChannel } from "@/lib/shipping/channel-filter";
import { bandIndex, clearMixCache, WEIGHT_BANDS } from "@/lib/shipping/blended-cost";
import { mergeItems, orderRefFrom, parseItemsArray, type OrderItem } from "@/lib/shipping/order-items";
import { loadZoneChart, uspsZone, usZip3, type ZoneChart } from "@/lib/shipping/usps-zones";

// Turns the "Ship Cost History" export (UPS invoice lines + USPS labels) into per-package
// costs, then into totals by carrier / service / origin / zone / weight tier.
// Names and addresses are read only to place each package; nothing personal is stored.

const REQUIRED = ["shipsource", "trackingnumber", "zone", "transactionamount", "billedweight", "weight", "destinationcity", "destinationstate", "originzip", "ups_chargeclasscode", "ups_chargedescription"];

/**
 * Optional destination-ZIP columns, the first with a value wins. Only the first 3 digits are kept: they place a
 * package in a zone (USPS's zone chart and UPS's zones both go by 3-digit prefix) without storing an address.
 */
const DEST_ZIP_COLUMNS = ["destinationzip", "destinationzipcode", "destinationpostalcode", "shiptozip", "shiptopostalcode", "usps_adjustedtozip"];

/** UPS Ground freight lines. Third-party/collect ones are excluded from the analysis (not our prepaid shipping)
 *  but still teach us each destination city's real zone, used to place USPS labels. */
const UPS_GROUND = /^Ground (Commercial|Residential)( Third Party| Collect)?$/i;

/** UPS charges on our prepaid Ground packages, split the way quotes are compared with them. */
export type UpsChargeTotals = { packages: number; freight: number; fuel: number; residential: number; weightHandling: number; other: number };
/** A warehouse's UPS charges, overall and per reality-check weight band (index into WEIGHT_BANDS). */
export type UpsCharges = UpsChargeTotals & { bands?: UpsChargeTotals[] };
type ChargeKind = "freight" | "fuel" | "residential" | "weightHandling" | "other";
const CHARGE_KINDS: ChargeKind[] = ["freight", "fuel", "residential", "weightHandling", "other"];
/** "handling": any other additional-handling line (size, its demand surcharge, corrections), placed per package. */
type LineKind = ChargeKind | "handling";

/** Over this billed weight a UPS quote already includes additional handling (UPS charges one per package). */
export const QUOTED_HANDLING_OVER_LB = 50;

/** Which bucket a UPS invoice line goes in. The Ground freight line itself is "freight". */
export function upsChargeKind(cls: string, desc: string): LineKind {
  if (cls.toUpperCase() === "FRT" && UPS_GROUND.test(desc)) return "freight";
  if (/fuel/i.test(desc) && !/address/i.test(desc)) return "fuel";
  if (/^residential/i.test(desc)) return "residential";
  // over 50 lb UPS adds handling by weight alone, so a quote at that weight already includes it
  if (/handling/i.test(desc) && /weight/i.test(desc) && !/correction|demand/i.test(desc)) return "weightHandling";
  if (/handling/i.test(desc)) return "handling";
  return "other";
}

/**
 * A package's charges in the buckets that are kept. Over 50 lb billed, every additional-handling line (by size,
 * its demand surcharge, corrections) counts as handling by weight: UPS charges one additional handling per
 * package, and the quote at that weight already has it. Lighter packages' handling is a surcharge ("other").
 */
export function packageCharges(lines: Record<LineKind, number>, billedLb: number): Record<ChargeKind, number> {
  const heavy = billedLb > QUOTED_HANDLING_OVER_LB;
  return {
    freight: lines.freight,
    fuel: lines.fuel,
    residential: lines.residential,
    weightHandling: lines.weightHandling + (heavy ? lines.handling : 0),
    other: lines.other + (heavy ? 0 : lines.handling),
  };
}

/** A package's order references from the cost report (optional columns; no names or street addresses). */
export type OrderRefs = {
  po: string | null;
  so: string | null;
  marketplace: string | null;
  channel: string | null;
  reference: string | null;
  shipRef: string | null;
  destCompany: string | null;
  /** What the customer paid for expedited shipping (the export's optional "freight" column), when over $0. */
  customerFreight: number | null;
  /** The Mango order (SO, else the ORD/WARRORD number in the UPS references) and whether it's a warranty replacement. */
  orderRef: string | null;
  warranty: boolean;
};
const REF_COLUMNS: Record<Exclude<keyof OrderRefs, "customerFreight" | "orderRef" | "warranty">, string> = { po: "customer_po", so: "so_number", marketplace: "marketplace", channel: "ups_pkgref5", reference: "reference1", shipRef: "ups_shiprefnum1", destCompany: "destinationcompanyname" };
const noRefs = (): OrderRefs => ({ po: null, so: null, marketplace: null, channel: null, reference: null, shipRef: null, destCompany: null, customerFreight: null, orderRef: null, warranty: false });

/** A package counted in a report's totals, for the Carrier choice report. */
/** A package's UPS charges in the surcharge ratio's buckets (null on USPS labels). */
export type PackageCharges = { freight: number | null; fuel: number | null; residential: number | null; weightHandling: number | null; other: number | null };
const NO_PACKAGE_CHARGES: PackageCharges = { freight: null, fuel: null, residential: null, weightHandling: null, other: null };
export type PackageRow = OrderRefs &
  PackageCharges & { tracking: string; carrier: "UPS" | "USPS"; service: string; origin: string; zone: number; actualWeight: number | null; billedWeight: number; cost: number; shippedAt: Date | null; destState: string | null; destZip3: string | null; uspsZone: number | null };

type UpsPkg = { refs: OrderRefs; actual?: number; cost: number; charges: Record<LineKind, number>; weight?: number; zone?: number; service?: "GROUND_COM" | "GROUND_RES"; billedToOthers?: boolean; account: string; originZip: string; city: string; state: string; destZip3?: string | null; date?: Date };
type UspsPkg = { refs: OrderRefs; tracking: string; cost: number; weight: number; originZip: string; city: string; state: string; destZip3: string | null; date?: Date };

export type ReportSummary = {
  rows: number;
  ups: { packages: number; used: number; cost: number };
  usps: { packages: number; used: number; cost: number };
  skipped: Record<string, number>;
  zoneSources: Record<string, number>;
  /** Our prepaid shipments per carrier / origin / zone. */
  zoneUsage: { carrier: string; origin: string; zone: number; count: number; cost: number }[];
  /** Each origin's zone boundaries learned from its UPS invoices (null = not enough data, textbook bands used). */
  zoneBands: Record<string, ZoneBands | null>;
  /** Each warehouse's UPS charges on the packages used (prepaid Ground, zones 2–8); missing on older reports. */
  upsCharges?: Record<string, UpsCharges>;
  /** Per origin and zone, a ZIP in the city we ship to most in that zone (prepaid UPS) — used as the quote destination. */
  suggestedQuoteZips: Record<string, Record<number, string>>;
  /**
   * USPS labels zoned with USPS's own zone chart (Settings → USPS zone chart): how many got a USPS zone, how many had
   * no destination ZIP in the report, and the chart's effective date (null: no chart uploaded). Missing on older reports.
   */
  uspsZones?: { zoned: number; noZip: number; chart: string | null; hasZipColumn: boolean };
  /** Per origin and USPS zone, the destination 3-digit prefix we ship to most (USPS labels), for the USPS-zone quotes. */
  uspsZonePrefixes?: Record<string, Record<number, string>>;
  /** Orders whose items came from Mango's order search (the export didn't carry them); set after processing. */
  orderSearch?: { missing: number; looked: number; found: number; failed: number; error?: string };
};

function text(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    if ("result" in v) return text(v.result as ExcelJS.CellValue);
    if ("richText" in v) return v.richText.map((r) => r.text).join("");
    if ("text" in v) return String(v.text);
  }
  return String(v).trim();
}
const num = (v: ExcelJS.CellValue) => {
  const n = Number(text(v));
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const noCharges = (): UpsChargeTotals => ({ packages: 0, freight: 0, fuel: 0, residential: 0, weightHandling: 0, other: 0 });
const roundCharges = (c: UpsChargeTotals): UpsChargeTotals => ({ packages: c.packages, freight: round2(c.freight), fuel: round2(c.fuel), residential: round2(c.residential), weightHandling: round2(c.weightHandling), other: round2(c.other) });
const date = (v: ExcelJS.CellValue) => {
  if (v instanceof Date) return v;
  const d = new Date(text(v));
  return isNaN(+d) ? undefined : d;
};

export async function processReport(reportId: string, file: Buffer) {
  const settings = await getSetting("shippingRates");
  const chart = await loadZoneChart().catch(() => null);
  await prisma.shippingReport.update({ where: { id: reportId }, data: { status: "RUNNING" } });
  try {
    const { summary, aggregates, dateFrom, dateTo, shipmentOrigins, packages, orderItems } = await parseReport(file, settings, async (rows) => {
      await prisma.shippingReport.update({ where: { id: reportId }, data: { progress: rows } });
    }, chart);
    // the packages and order items first: the report turns READY only once everything that reads it is in place
    // (otherwise the blended cost could build, and cache, its mix from a part-saved report)
    await savePackages(reportId, packages);
    await saveOrderItems(reportId, orderItems);
    await prisma.$transaction([
      prisma.shippingHistoryAgg.deleteMany({ where: { reportId } }),
      prisma.shippingHistoryAgg.createMany({ data: aggregates.map((a) => ({ ...a, reportId })) }),
      prisma.shippingReport.update({
        where: { id: reportId },
        data: { status: "READY", rowCount: summary.rows, progress: summary.rows, summary: summary as unknown as Prisma.InputJsonValue, dateFrom, dateTo, finishedAt: new Date() },
      }),
    ]);
    clearMixCache();
    // orders without items in the export: Mango's order search, without holding up the report
    void import("@/lib/shipping/mango-orders").then((m) => m.fillOrderItems(reportId)).catch((err) => console.error("[shipping] Mango order search failed", err));
    await saveShipmentOrigins(shipmentOrigins).catch((err) => console.error("[shipping] couldn't save shipment origins", err));
    return summary;
  } catch (err) {
    await prisma.shippingReport.update({ where: { id: reportId }, data: { status: "FAILED", error: err instanceof Error ? err.message : String(err), finishedAt: new Date() } });
    throw err;
  }
}

/** Replaces a report's package rows (for the Carrier choice report). */
async function savePackages(reportId: string, packages: PackageRow[]) {
  await prisma.shippingPackage.deleteMany({ where: { reportId } });
  for (let i = 0; i < packages.length; i += 5000) await prisma.shippingPackage.createMany({ data: packages.slice(i, i + 5000).map((p) => ({ ...p, reportId })) });
}

/** Replaces a report's order items (the products on each Mango order, for a product's own shipments). */
async function saveOrderItems(reportId: string, orders: Map<string, OrderItem[]>) {
  await prisma.shippingOrderItem.deleteMany({ where: { reportId } });
  const rows = [...orders].flatMap(([orderRef, items]) => items.map((i) => ({ reportId, orderRef, partNumber: i.partNumber, qty: i.qty, source: "report" })));
  for (let i = 0; i < rows.length; i += 5000) await prisma.shippingOrderItem.createMany({ data: rows.slice(i, i + 5000), skipDuplicates: true });
}

const ORIGIN_RETENTION_DAYS = 120;
type ShipmentOriginRow = { tracking: string; origin: string; carrier: string; billing: "prepaid" | "collect"; shippedAt: Date | null };

/** Remembers which warehouse shipped each package, and who paid (new tracking numbers; billing is corrected on known ones), and forgets old ones. */
export async function saveShipmentOrigins(rows: ShipmentOriginRow[]) {
  for (let i = 0; i < rows.length; i += 5000) await prisma.shipmentOrigin.createMany({ data: rows.slice(i, i + 5000), skipDuplicates: true });
  // rows saved before billing was recorded default to prepaid
  const collect = rows.filter((r) => r.billing === "collect").map((r) => r.tracking);
  for (let i = 0; i < collect.length; i += 5000) await prisma.shipmentOrigin.updateMany({ where: { tracking: { in: collect.slice(i, i + 5000) }, billing: { not: "collect" } }, data: { billing: "collect" } });
  await prisma.shipmentOrigin.deleteMany({ where: { OR: [{ shippedAt: { lt: new Date(Date.now() - ORIGIN_RETENTION_DAYS * 86_400_000) } }, { shippedAt: null, createdAt: { lt: new Date(Date.now() - ORIGIN_RETENTION_DAYS * 86_400_000) } }] } });
}

export async function parseReport(file: Buffer, settings: ShippingRatesSettings, onProgress?: (rows: number) => Promise<void>, chart: ZoneChart | null = null) {
  const originByZip = new Map(settings.origins.map((o) => [o.zip.slice(0, 5), o.code]));
  const zipByOrigin = new Map(settings.origins.map((o) => [o.code, o.zip.slice(0, 5)]));
  const ups = new Map<string, UpsPkg>();
  const usps: UspsPkg[] = [];
  // order → its products (the first line of the order with items wins)
  const orderItems = new Map<string, OrderItem[]>();
  const skipped: Record<string, number> = {};
  const skip = (why: string) => (skipped[why] = (skipped[why] ?? 0) + 1);
  let rows = 0;
  let col: Record<string, number> | null = null;

  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(file), { sharedStrings: "cache", hyperlinks: "ignore", styles: "ignore", worksheets: "emit", entries: "emit" });
  let sheetDone = false;
  for await (const sheet of reader) {
    if (sheetDone) break;
    for await (const row of sheet) {
      const values = row.values as ExcelJS.CellValue[];
      if (!col) {
        col = {};
        values.forEach((v, i) => {
          const name = text(v).toLowerCase();
          if (name && !(name in col!)) col![name] = i;
        });
        const missing = REQUIRED.filter((k) => !(k in col!));
        if (missing.length) throw new Error(`This doesn't look like the Ship Cost History report: missing column(s) ${missing.join(", ")}.`);
        continue;
      }
      const get = (k: string) => values[col![k]];
      /** The destination's 3-digit ZIP prefix, from the first ZIP column with a value. */
      const destZip3 = () => {
        // a US ZIP only: a foreign postal code's digits aren't a US prefix
        const country = "destinationcountry" in col! ? text(get("destinationcountry")) : "";
        for (const c of DEST_ZIP_COLUMNS) if (c in col!) {
          const z = usZip3(text(get(c)), country);
          if (z) return z;
        }
        return null;
      };
      /** Fills the order references still empty from this line (the first line with a value wins). */
      const fillRefs = (refs: OrderRefs) => {
        for (const [k, c] of Object.entries(REF_COLUMNS) as [Exclude<keyof OrderRefs, "customerFreight" | "orderRef" | "warranty">, string][]) if (!refs[k] && c in col!) refs[k] = text(get(c)).slice(0, 120) || null;
        // the Mango order: the SO, else an ORD/WARRORD number in any of the line's references
        if (!refs.orderRef) {
          const o = orderRefFrom(refs.so, ["reference1", "reference2", "reference3", "reference4", "ups_shiprefnum1", "ups_shiprefnum2"].map((c) => (c in col! ? text(get(c)) : null)));
          if (o) Object.assign(refs, o);
        }
        // the order's products (Item_ID is our part number); the ItemID/quantity columns when there's no array
        if (refs.orderRef && !orderItems.has(refs.orderRef)) {
          let items = "items_array" in col! ? parseItemsArray(text(get("items_array"))) : [];
          if (!items.length && "itemid" in col!) items = mergeItems([{ partNumber: text(get("itemid")), qty: "quantity" in col! ? num(get("quantity")) : 1 }]);
          if (items.length) orderItems.set(refs.orderRef, items);
        }
        // the channel: UPS reference 5, else Mango's Customer_Number (USPS labels carry only the latter; they agree when both exist)
        if (!refs.channel && "customer_number" in col!) refs.channel = text(get("customer_number")).slice(0, 120) || null;
        // a customer-paid expedited charge: the largest on any of the package's lines
        if ("freight" in col!) {
          const paid = num(get("freight"));
          if (paid > 0 && paid > (refs.customerFreight ?? 0)) refs.customerFreight = round2(paid);
        }
        // the company column holds the recipient's own name on many labels: never keep a person's name
        if (refs.destCompany && "destinationname" in col! && refs.destCompany.toLowerCase() === text(get("destinationname")).toLowerCase()) refs.destCompany = null;
      };
      rows++;
      if (onProgress && rows % 5000 === 0) await onProgress(rows);
      const source = text(get("shipsource")).toUpperCase();
      const tracking = text(get("trackingnumber"));
      if (source === "UPS") {
        if (!tracking) {
          skip("UPS line without tracking number");
          continue;
        }
        let p = ups.get(tracking);
        if (!p) {
          p = { refs: noRefs(), cost: 0, charges: { freight: 0, fuel: 0, residential: 0, weightHandling: 0, handling: 0, other: 0 }, account: tracking.startsWith("1Z") ? tracking.slice(2, 8).toUpperCase() : "", originZip: text(get("originzip")).slice(0, 5), city: "", state: "" };
          ups.set(tracking, p);
        }
        const amount = num(get("transactionamount"));
        p.cost += amount;
        if (!p.originZip) p.originZip = text(get("originzip")).slice(0, 5);
        const cls = text(get("ups_chargeclasscode")).toUpperCase();
        const desc = text(get("ups_chargedescription"));
        p.charges[upsChargeKind(cls, desc)] += amount;
        fillRefs(p.refs);
        if (!p.destZip3) p.destZip3 = destZip3();
        if (cls === "FRT" && UPS_GROUND.test(desc) && p.weight === undefined) {
          p.weight = num(get("billedweight"));
          p.actual = num(get("weight")) || undefined;
          p.zone = parseInt(text(get("zone")), 10);
          p.service = /residential/i.test(desc) ? "GROUND_RES" : "GROUND_COM";
          p.billedToOthers = /third party|collect/i.test(desc);
          p.city = text(get("destinationcity"));
          p.state = text(get("destinationstate")).toUpperCase();
          p.date = date(get("transactiondate"));
        }
      } else if (source === "USPS") {
        const refs = noRefs();
        fillRefs(refs);
        usps.push({
          refs,
          tracking,
          cost: num(get("transactionamount")),
          weight: num(get("weight")),
          originZip: text(get("originzip")).slice(0, 5),
          city: text(get("destinationcity")),
          state: text(get("destinationstate")).toUpperCase(),
          destZip3: destZip3(),
          date: date(get("transactiondate")),
        });
      } else {
        skip(`Unknown carrier "${source || "blank"}"`);
      }
    }
    sheetDone = true;
  }
  if (!col) throw new Error("The workbook has no rows.");

  type Key = string;
  const agg = new Map<Key, { carrier: string; service: string; origin: string; zone: number; zoneSource: string; weight: number; count: number; total: number; minCost: number; maxCost: number }>();
  const zoneSources: Record<string, number> = {};
  let dateFrom: Date | undefined, dateTo: Date | undefined;
  const add = (carrier: string, service: string, origin: string, zone: number, zoneSource: string, weight: number, cost: number, d?: Date) => {
    const k = [carrier, service, origin, zone, zoneSource, weight].join("|");
    const a = agg.get(k) ?? { carrier, service, origin, zone, zoneSource, weight, count: 0, total: 0, minCost: Infinity, maxCost: -Infinity };
    a.count++;
    a.total += cost;
    a.minCost = Math.min(a.minCost, cost);
    a.maxCost = Math.max(a.maxCost, cost);
    agg.set(k, a);
    zoneSources[`${carrier} ${zoneSource}`] = (zoneSources[`${carrier} ${zoneSource}`] ?? 0) + 1;
    if (d) {
      if (!dateFrom || d < dateFrom) dateFrom = d;
      if (!dateTo || d > dateTo) dateTo = d;
    }
  };

  // UPS packages; also learn each destination city's real zone from each origin.
  const learned = new Map<string, Map<number, number>>();
  /** origin|3-digit prefix → UPS zones seen (UPS zones are set by 3-digit prefix, so this beats the city). */
  const learnedZip3 = new Map<string, Map<number, number>>();
  const bandSamples: Record<string, { miles: number; zone: number }[]> = {};
  const topCities = new Map<string, number>(); // "origin|zone|CITY|ST" -> prepaid UPS packages
  const cityKey = (origin: string, city: string, state: string) => `${origin}|${city.trim().toUpperCase()}|${state.trim().toUpperCase()}`;
  let upsUsed = 0, upsCost = 0, uspsUsed = 0, uspsCost = 0;
  const packages: PackageRow[] = [];
  // channels that deliver to businesses: only their packages keep the destination company (no personal names)
  const businessSet = new Set((settings.businessChannels ?? []).map(normChannel).filter(Boolean));
  const business = (r: OrderRefs) => {
    const ch = packageChannel(r);
    return !!ch && businessSet.has(normChannel(ch));
  };
  const upsCharges: Record<string, UpsCharges> = {};
  for (const [tracking, p] of ups) {
    upsCost += p.cost;
    if (!p.service || p.weight === undefined) {
      skip("UPS package not shipped with UPS Ground (collect, air, hundredweight or adjustment only)");
      continue;
    }
    const origin = settings.upsAccounts[p.account] ?? originByZip.get(p.originZip);
    if (!origin) {
      skip("UPS package from an unmapped account/warehouse");
      continue;
    }
    if (!p.zone || p.zone < 2 || p.zone > 8) {
      skip("UPS package outside zones 2–8 (Alaska, Hawaii, territories, international)");
      continue;
    }
    if (p.city && p.state) {
      const k = cityKey(origin, p.city, p.state);
      const m = learned.get(k) ?? new Map<number, number>();
      m.set(p.zone, (m.get(p.zone) ?? 0) + 1);
      learned.set(k, m);
    }
    if (p.destZip3) {
      const k = `${origin}|${p.destZip3}`;
      const m = learnedZip3.get(k) ?? new Map<number, number>();
      m.set(p.zone, (m.get(p.zone) ?? 0) + 1);
      learnedZip3.set(k, m);
    }
    if (p.city && p.state) {
      const loc = cityPoint(p.city, p.state);
      const o = zipPoint(zipByOrigin.get(origin) ?? "");
      if (loc?.precision === "city" && o) (bandSamples[origin] ??= []).push({ miles: distanceMiles(o, loc.point), zone: p.zone });
    }
    if (p.billedToOthers) {
      skip("UPS package billed to a third party or the receiver (not our prepaid shipping)");
      continue;
    }
    if (p.cost <= 0) {
      skip("UPS package with no net cost (fully adjusted/voided)");
      continue;
    }
    add("UPS", p.service, origin, p.zone, "actual", upsTier(p.weight), p.cost, p.date);
    upsUsed++;
    const c = (upsCharges[origin] ??= { ...noCharges(), bands: WEIGHT_BANDS.map(noCharges) });
    const band = c.bands![bandIndex(upsTier(p.weight))];
    const charges = packageCharges(p.charges, p.weight);
    // the destination company is kept only for channels ticked as business (Settings): elsewhere it's often a person
    packages.push({ ...p.refs, ...charges, destCompany: business(p.refs) ? p.refs.destCompany : null, tracking, carrier: "UPS", service: p.service, origin, zone: p.zone, actualWeight: p.actual ?? null, billedWeight: upsTier(p.weight), cost: Math.round(p.cost * 100) / 100, shippedAt: p.date ?? null, destState: p.state || null, destZip3: p.destZip3 ?? null, uspsZone: uspsZone(chart, p.originZip || (zipByOrigin.get(origin) ?? ""), p.destZip3) });
    for (const t of [c, band]) {
      t.packages++;
      for (const k of CHARGE_KINDS) t[k] += charges[k];
    }
    if (p.city && p.state) {
      const k = `${origin}|${p.zone}|${p.city.trim().toUpperCase()}|${p.state}`;
      topCities.set(k, (topCities.get(k) ?? 0) + 1);
    }
  }

  const zoneBands: Record<string, ZoneBands | null> = {};
  for (const o of settings.origins) zoneBands[o.code] = fitZoneBands(bandSamples[o.code] ?? []);
  const suggestedQuoteZips: Record<string, Record<number, string>> = {};
  const bestCity = new Map<string, { count: number; city: string; state: string }>();
  for (const [k, count] of topCities) {
    const [origin, zone, city, state] = k.split("|");
    const key = `${origin}|${zone}`;
    if (!bestCity.has(key) || bestCity.get(key)!.count < count) bestCity.set(key, { count, city, state });
  }
  for (const [key, c] of bestCity) {
    const [origin, zone] = key.split("|");
    const loc = cityPoint(c.city, c.state);
    const zip = loc?.precision === "city" ? nearestZip(loc.point) : null;
    if (zip) (suggestedQuoteZips[origin] ??= {})[Number(zone)] = zip;
  }

  // USPS labels. Their real USPS zone comes from USPS's zone chart when the report has the destination ZIP. The
  // blend's zone columns are UPS zones, so each label is also placed in one: the UPS zone of the same 3-digit prefix
  // from our UPS invoices, else of the same city, else estimated by distance (else its USPS zone, else the state).
  const uspsZones = { zoned: 0, noZip: 0, chart: chart?.effectiveDate ?? (chart ? "unknown" : null), hasZipColumn: false };
  const prefixCounts = new Map<string, number>(); // origin|uspsZone|prefix → labels
  const top = (m: Map<number, number>) => [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
  for (const p of usps) {
    uspsCost += p.cost;
    const origin = originByZip.get(p.originZip);
    if (!origin) {
      skip("USPS label from an unknown origin ZIP");
      continue;
    }
    if (NON_CONTIGUOUS.has(p.state)) {
      skip("USPS label outside zones 2–8 (Alaska, Hawaii, territories, military)");
      continue;
    }
    if (p.cost <= 0 || p.weight <= 0) {
      skip("USPS label with no cost or weight (refunded/voided)");
      continue;
    }
    const real = uspsZone(chart, p.originZip, p.destZip3);
    if (p.destZip3) uspsZones.hasZipColumn = true;
    else uspsZones.noZip++;
    if (real != null) {
      uspsZones.zoned++;
      const k = `${origin}|${real}|${p.destZip3}`;
      prefixCounts.set(k, (prefixCounts.get(k) ?? 0) + 1);
    }
    let zone: number | undefined;
    let source = "";
    const byPrefix = p.destZip3 ? learnedZip3.get(`${origin}|${p.destZip3}`) : undefined;
    const seen = learned.get(cityKey(origin, p.city, p.state));
    if (byPrefix) {
      zone = top(byPrefix);
      source = "ups-zip3";
    } else if (seen) {
      zone = top(seen);
      source = "ups-city";
    } else {
      const est = estimateZone(zipByOrigin.get(origin)!, p.city, p.state, zoneBands[origin] ?? undefined);
      if (est?.precision === "city") {
        zone = est.zone;
        source = "distance";
      } else if (real != null && real <= 8) {
        zone = real;
        source = "usps-chart";
      } else if (est) {
        zone = est.zone;
        source = "distance-state";
      }
    }
    if (!zone) {
      skip("USPS label whose destination couldn't be located");
      continue;
    }
    add("USPS", "GROUND_ADVANTAGE", origin, zone, source, uspsTier(p.weight), p.cost, p.date);
    uspsUsed++;
    // USPS labels don't say home or business, and their company column is usually the person: never kept
    packages.push({ ...p.refs, ...NO_PACKAGE_CHARGES, destCompany: business(p.refs) ? p.refs.destCompany : null, tracking: p.tracking.replace(/\s/g, ""), carrier: "USPS", service: "GROUND_ADVANTAGE", origin, zone, actualWeight: p.weight, billedWeight: uspsTier(p.weight), cost: Math.round(p.cost * 100) / 100, shippedAt: p.date ?? null, destState: p.state || null, destZip3: p.destZip3, uspsZone: real });
  }
  const uspsZonePrefixes: Record<string, Record<number, string>> = {};
  const bestPrefix = new Map<string, number>();
  for (const [k, n] of prefixCounts) {
    const [origin, z, prefix] = k.split("|");
    if ((bestPrefix.get(`${origin}|${z}`) ?? 0) < n) {
      bestPrefix.set(`${origin}|${z}`, n);
      (uspsZonePrefixes[origin] ??= {})[Number(z)] = prefix;
    }
  }

  const aggregates = [...agg.values()].map((a) => ({
    ...a,
    weight: new Prisma.Decimal(a.weight),
    total: new Prisma.Decimal(a.total.toFixed(2)),
    minCost: new Prisma.Decimal(a.minCost.toFixed(2)),
    maxCost: new Prisma.Decimal(a.maxCost.toFixed(2)),
  }));
  const usage = new Map<string, { carrier: string; origin: string; zone: number; count: number; cost: number }>();
  for (const a of agg.values()) {
    const k = `${a.carrier}|${a.origin}|${a.zone}`;
    const u = usage.get(k) ?? { carrier: a.carrier, origin: a.origin, zone: a.zone, count: 0, cost: 0 };
    u.count += a.count;
    u.cost = Math.round((u.cost + a.total) * 100) / 100;
    usage.set(k, u);
  }
  const summary: ReportSummary = {
    rows,
    ups: { packages: ups.size, used: upsUsed, cost: Math.round(upsCost * 100) / 100 },
    usps: { packages: usps.length, used: uspsUsed, cost: Math.round(uspsCost * 100) / 100 },
    skipped,
    zoneSources,
    zoneBands,
    suggestedQuoteZips,
    uspsZones,
    uspsZonePrefixes,
    upsCharges: Object.fromEntries(Object.entries(upsCharges).map(([o, c]) => [o, { ...roundCharges(c), bands: c.bands!.map(roundCharges) }])),
    zoneUsage: [...usage.values()].sort((a, b) => a.carrier.localeCompare(b.carrier) || a.origin.localeCompare(b.origin) || a.zone - b.zone),
  };
  // which warehouse shipped each package (tracking number → warehouse) and who paid, for placing a product's shipments
  const shipmentOrigins: ShipmentOriginRow[] = [];
  for (const [tracking, p] of ups) {
    const origin = settings.upsAccounts[p.account] ?? originByZip.get(p.originZip);
    if (origin) shipmentOrigins.push({ tracking, origin, carrier: "UPS", billing: p.billedToOthers ? "collect" : "prepaid", shippedAt: p.date ?? null });
  }
  for (const p of usps) {
    const origin = originByZip.get(p.originZip);
    if (p.tracking && origin && p.cost > 0) shipmentOrigins.push({ tracking: p.tracking.replace(/\s/g, ""), origin, carrier: "USPS", billing: "prepaid", shippedAt: p.date ?? null });
  }
  return { summary, aggregates, dateFrom, dateTo, shipmentOrigins, packages, orderItems };
}
