import { plainValue } from "@/lib/salsify";
import type { PackagingSettings } from "@/lib/settings";
import type { Product } from "@/lib/packaging/engine";

// Salsify records in the Packaging Configurator's own fields, including Case Pack Program SKUs
// (`<core>-CASE-<qty>`), which are sized from their core SKU's record. Pure: no database, no network.

type Fields = PackagingSettings["salsify"]["fields"];
type CasePackFields = PackagingSettings["salsify"]["casePack"];

export function num(v: unknown): number | null {
  const s = plainValue(v);
  if (s == null) return null;
  const n = Number(s.replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}
export const bool = (v: unknown) => ["1", "true", "yes", "y", "x"].includes((plainValue(v) ?? "").toLowerCase());

/** Where a case pack's size comes from: that many units of the core SKU, or the core's inner or master carton. */
export const CASE_SOURCES = ["UNITS", "INNER", "MASTER"] as const;
export type CaseSource = (typeof CASE_SOURCES)[number];

export type MappedProduct = {
  partNumber: string;
  name: string;
  height: number | null;
  width: number | null;
  length: number | null;
  weight: number | null;
  upc: string | null;
  foldable: boolean;
  shipsOwn: boolean;
  /** How it ships today (optional; all four or none). */
  packedHeight: number | null;
  packedWidth: number | null;
  packedLength: number | null;
  packedWeight: number | null;
  error: string | null;
  /** Case Pack Program only: the core SKU, how many of it the case holds, and where the size came from. */
  caseOf?: string | null;
  caseQty?: number | null;
  caseSource?: CaseSource | null;
};

/** A Salsify record in the tool's own fields. Missing size or weight is kept, with what's missing. */
export function mapPackagingProduct(id: string, record: Record<string, unknown>, f: Fields): MappedProduct {
  const size = { height: num(record[f.height]), width: num(record[f.width]), length: num(record[f.length]), weight: num(record[f.weight]) };
  const missing = (["length", "width", "height", "weight"] as const).filter((k) => size[k] == null);
  const read = (field: string) => (field ? num(record[field]) : null);
  const packed = { packedHeight: read(f.packedHeight), packedWidth: read(f.packedWidth), packedLength: read(f.packedLength), packedWeight: read(f.packedWeight) };
  // a partial packaged size can't be compared: keep all four or none
  const packedComplete = Object.values(packed).every((v) => v != null);
  return {
    partNumber: id,
    name: plainValue(record[f.name]) ?? id,
    ...size,
    upc: f.upc ? plainValue(record[f.upc]) : null,
    foldable: f.foldable ? bool(record[f.foldable]) : false,
    shipsOwn: f.shipsOwn ? bool(record[f.shipsOwn]) : false,
    ...(packedComplete ? packed : { packedHeight: null, packedWidth: null, packedLength: null, packedWeight: null }),
    error: missing.length ? `Salsify has no ${missing.join(", ")} (fields "${missing.map((k) => f[k]).join('", "')}")` : null,
  };
}

// ─── Case Pack Program ───────────────────────────────────────────────────────

/** `00062-CASE-10` → { core: "00062", qty: 10 }; null when the SKU isn't in that form. */
export function parseCaseSku(sku: string): { core: string; qty: number } | null {
  const m = /^(.+)-CASE-(\d+)$/i.exec(sku.trim());
  if (!m) return null;
  const qty = Number(m[2]);
  return qty >= 1 ? { core: m[1], qty } : null;
}

/** Whether a record's status property says it's in the Case Pack Program (off when either setting is blank). */
export function isCasePack(record: Record<string, unknown>, c: CasePackFields): boolean {
  if (!c.statusProperty.trim() || !c.statusValue.trim()) return false;
  const v = plainValue(record[c.statusProperty]);
  return v != null && v.trim().toLowerCase() === c.statusValue.trim().toLowerCase();
}

/** The core SKU a case-pack record needs, or null for any other record (or a case SKU not in the right form). */
export function caseCoreOf(id: string, record: Record<string, unknown>, c: CasePackFields): string | null {
  return isCasePack(record, c) ? (parseCaseSku(id)?.core ?? null) : null;
}

function carton(core: Record<string, unknown>, q: string, l: string, w: string, h: string, wt: string) {
  const read = (field: string) => (field ? num(core[field]) : null);
  return { quantity: read(q), length: read(l), width: read(w), height: read(h), weight: read(wt) };
}

/**
 * A Case Pack Program record sized from its core SKU: the matching inner (then master) carton, shipped as is;
 * otherwise `qty` units of the core's own size and weight. Records not in the program are returned unchanged.
 * The case keeps its own part number, name, UPC and current shipping size.
 */
export function resolveCasePack(mapped: MappedProduct, record: Record<string, unknown>, core: Record<string, unknown> | null, f: Fields, c: CasePackFields): MappedProduct {
  if (!isCasePack(record, c)) return { ...mapped, caseOf: null, caseQty: null, caseSource: null };
  const parsed = parseCaseSku(mapped.partNumber);
  const blank = { height: null, width: null, length: null, weight: null, foldable: false, shipsOwn: false };
  if (!parsed) return { ...mapped, ...blank, caseOf: null, caseQty: null, caseSource: null, error: `Case Pack Program SKU isn't in the <core SKU>-CASE-<quantity> form` };
  const { core: coreId, qty } = parsed;
  const base = { ...mapped, caseOf: coreId, caseQty: qty };
  if (!core) return { ...base, ...blank, caseSource: null, error: `Case pack of ${coreId}: ${coreId} isn't in Salsify` };

  const cartons: [CaseSource, ReturnType<typeof carton>][] = [
    ["INNER", carton(core, c.innerQuantity, c.innerLength, c.innerWidth, c.innerHeight, c.innerWeight)],
    ["MASTER", carton(core, c.masterQuantity, c.masterLength, c.masterWidth, c.masterHeight, c.masterWeight)],
  ];
  for (const [source, k] of cartons) {
    if (k.quantity !== qty || k.length == null || k.width == null || k.height == null || k.weight == null) continue;
    return { ...base, height: k.height, width: k.width, length: k.length, weight: k.weight, foldable: false, shipsOwn: true, caseSource: source, error: null };
  }

  const unit = mapPackagingProduct(coreId, core, f);
  if (unit.error) return { ...base, ...blank, caseSource: null, error: `Case pack of ${coreId}: ${unit.error}` };
  return { ...base, height: unit.height, width: unit.width, length: unit.length, weight: unit.weight, foldable: unit.foldable, shipsOwn: unit.shipsOwn, caseSource: "UNITS", error: null };
}

/**
 * Maps one page of Salsify records, sizing case packs from their core SKUs. A core on the same page is used
 * as read; others come from `readCore`, cached in `cache` so a core is read once per sync.
 */
export async function mapPage(
  records: { id: string; record: Record<string, unknown> }[],
  s: PackagingSettings["salsify"],
  readCore: (id: string) => Promise<Record<string, unknown> | null>,
  cache: Map<string, Record<string, unknown> | null>,
): Promise<MappedProduct[]> {
  const onPage = new Map(records.map((r) => [r.id, r.record]));
  const out: MappedProduct[] = [];
  for (const { id, record } of records) {
    const mapped = mapPackagingProduct(id, record, s.fields);
    const coreId = caseCoreOf(id, record, s.casePack);
    let core: Record<string, unknown> | null = null;
    if (coreId) {
      if (onPage.has(coreId)) core = onPage.get(coreId)!;
      else {
        if (!cache.has(coreId)) cache.set(coreId, await readCore(coreId));
        core = cache.get(coreId) ?? null;
      }
    }
    out.push(resolveCasePack(mapped, record, core, s.fields, s.casePack));
  }
  return out;
}

/** A shipment line in engine units: a case pack of N units becomes N × the order quantity of its core's size. */
export function expandItems<T extends { product: Product; quantity: number }>(items: T[]): T[] {
  return items.map((i) => (i.product.caseUnits ? { ...i, quantity: i.quantity * i.product.caseUnits } : i));
}

/** How the case pack reads in the UI: "10 × 00062", "Inner carton of 24 (00062)". */
export function caseLabel(p: { caseOf?: string | null; caseQty?: number | null; caseSource?: string | null }): string | null {
  if (!p.caseOf || !p.caseQty) return null;
  if (p.caseSource === "INNER") return `Inner carton of ${p.caseQty} (${p.caseOf})`;
  if (p.caseSource === "MASTER") return `Master carton of ${p.caseQty} (${p.caseOf})`;
  return `${p.caseQty} × ${p.caseOf}`;
}
