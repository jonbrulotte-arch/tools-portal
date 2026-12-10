import { createHash } from "node:crypto";
import JSZip from "jszip";

// Item ID Sync's pure parts: reading Walmart's Item report (CSV, or a zip holding it) and working out each SKU's
// four Salsify values.

/** The report columns used, found by name (case, spaces and punctuation ignored, so "Life Cycle Status" matches too). */
export const REPORT_COLUMNS = {
  sku: "SKU",
  itemId: "Item ID",
  itemName: "Product Name",
  lifecycle: "Lifecycle Status",
  publish: "Publish Status",
  category: "Lagtime Category",
} as const;
type Column = keyof typeof REPORT_COLUMNS;

export type ItemRow = { sku: string; itemId: string; itemName: string; lifecycle: string; publish: string; category: string };
/** The four values written to Salsify, keyed like the settings' `properties`. Blank = left as it is in Salsify. */
export type ItemValues = { itemId: string; itemName: string; status: string; category: string };
export const VALUE_KEYS = ["itemId", "itemName", "status", "category"] as const;

/** RFC 4180 CSV: quoted fields, "" for a quote, commas and line breaks inside quotes, a leading BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The report's rows with the columns Item ID Sync uses. Throws naming the missing columns (and the ones found)
 * when the file isn't an Item report. Rows without a SKU are skipped; a SKU listed twice keeps its first row.
 */
export function readItemReport(text: string): { rows: ItemRow[]; skipped: number } {
  const [header, ...data] = parseCsv(text);
  if (!header) throw new Error("The report is empty.");
  const index = new Map(header.map((h, i) => [norm(h), i]));
  const at = {} as Record<Column, number>;
  const missing: string[] = [];
  for (const [key, name] of Object.entries(REPORT_COLUMNS) as [Column, string][]) {
    const i = index.get(norm(name));
    if (i === undefined) missing.push(name);
    else at[key] = i;
  }
  if (missing.length) {
    const found = header.slice(0, 15).map((h) => h.trim()).filter(Boolean);
    throw new Error(`This isn't Walmart's Item report, or it lacks the column${missing.length === 1 ? "" : "s"} ${missing.map((m) => `"${m}"`).join(", ")}. Columns found: ${found.join(", ")}${header.length > 15 ? ", …" : ""}.`);
  }
  const seen = new Set<string>();
  const rows: ItemRow[] = [];
  let skipped = 0;
  for (const r of data) {
    const get = (k: Column) => (r[at[k]] ?? "").trim();
    const sku = get("sku");
    if (!sku || seen.has(sku.toLowerCase())) {
      skipped++;
      continue;
    }
    seen.add(sku.toLowerCase());
    rows.push({ sku, itemId: get("itemId"), itemName: get("itemName"), lifecycle: get("lifecycle"), publish: get("publish"), category: get("category") });
  }
  return { rows, skipped };
}

/** "ACTIVE - PUBLISHED"; blank (left as it is) unless both parts are given. */
export function statusValue(lifecycle: string, publish: string) {
  return lifecycle && publish ? `${lifecycle} - ${publish}` : "";
}

export function targetValues(r: ItemRow): ItemValues {
  return { itemId: r.itemId, itemName: r.itemName, status: statusValue(r.lifecycle, r.publish), category: r.category };
}

/** Identifies a SKU's four values, to tell whether they changed since they were last confirmed in Salsify. */
export function valuesHash(v: ItemValues) {
  return createHash("sha1")
    .update(JSON.stringify(VALUE_KEYS.map((k) => v[k])))
    .digest("hex");
}

/** The values to write: those given (not blank) that differ from Salsify's. */
export function diffValues(current: ItemValues, target: ItemValues): Partial<ItemValues> {
  const out: Partial<ItemValues> = {};
  for (const k of VALUE_KEYS) if (target[k] && target[k] !== current[k]) out[k] = target[k];
  return out;
}

const isZip = (b: Uint8Array) => b.length > 3 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

/** A downloaded or uploaded report as text: the CSV itself, or the (largest) CSV in a zip. */
export async function reportText(bytes: Uint8Array): Promise<string> {
  if (!isZip(bytes)) return new TextDecoder("utf-8").decode(bytes);
  const zip = await JSZip.loadAsync(bytes);
  const files = Object.values(zip.files).filter((f) => !f.dir && /\.(csv|txt)$/i.test(f.name) && !f.name.startsWith("__MACOSX/"));
  if (!files.length) throw new Error("The zip has no CSV file in it.");
  const texts = await Promise.all(files.map((f) => f.async("string")));
  return texts.reduce((a, b) => (b.length > a.length ? b : a));
}
