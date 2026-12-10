import { inflateRawSync } from "node:zlib";
import { prisma } from "@/lib/prisma";

// USPS's National Zone Charts Matrix (PostalPro): the USPS zone from any 3-digit origin ZIP prefix to any 3-digit
// destination prefix. Format2.txt holds one row per origin prefix: the prefix (3 characters), then for each
// destination prefix 001–999 a zone digit and a filler character. The exceptions file only covers Freely Associated
// States and military mail, which are outside the zones 2–8 this tool works with, so it isn't read.

/** Origin prefix → 999 zone characters (destination prefix NNN at index NNN − 1). */
export type ZoneChart = { effectiveDate: string | null; origins: Record<string, string> };

const ROW_MIN = 3 + 999 * 2 - 1; // the last filler can be trimmed

/** Reads the files in a zip archive (stored or deflated entries only). Pure. */
export function readZip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  // the end-of-central-directory record is in the last 64 KB + 22 bytes
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("That isn't a readable zip file.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("The zip file's directory is damaged.");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (flags & 1) throw new Error("The zip file is password-protected.");
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("The zip file is damaged.");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method === 0) out.set(name, Buffer.from(data));
    else if (method === 8) out.set(name, inflateRawSync(data, { maxOutputLength: 50 * 1024 * 1024 }));
  }
  return out;
}

const isoDate = (mmddyyyy: string) => (/^\d{8}$/.test(mmddyyyy) ? `${mmddyyyy.slice(4)}-${mmddyyyy.slice(0, 2)}-${mmddyyyy.slice(2, 4)}` : null);

/** Parses the USPS zip or its Format2.txt. Throws a readable error for anything else. Pure. */
export function parseZoneChart(file: Buffer): ZoneChart {
  let text: string;
  let update: string | null = null;
  if (file.length >= 4 && file.readUInt32LE(0) === 0x04034b50) {
    const files = readZip(file);
    const find = (re: RegExp) => [...files.entries()].find(([n]) => re.test(n.split("/").pop() ?? ""))?.[1];
    const f2 = find(/^format2\.txt$/i);
    if (!f2) throw new Error("The zip has no Format2.txt. Upload the National Zone Charts Matrix from USPS PostalPro.");
    text = f2.toString("latin1");
    update = find(/^zonecharts_update\.txt$/i)?.toString("latin1") ?? null;
  } else {
    text = file.toString("latin1");
  }
  const lines = text.split(/\r?\n/);
  let effectiveDate = isoDate(lines[0]?.trim().slice(0, 8) ?? "");
  if (!effectiveDate && update) {
    const m = /Effective:\s*(\d{2})\/(\d{2})\/(\d{4})/.exec(update);
    if (m) effectiveDate = `${m[3]}-${m[1]}-${m[2]}`;
  }
  const origins: Record<string, string> = {};
  for (const [i, line] of lines.entries()) {
    // the first line is the effective date (MMDDYYYY), padded like a row
    if ((i === 0 && /^\d{8}\s/.test(line)) || line.length < ROW_MIN || !/^\d{3}/.test(line)) continue;
    let zones = "";
    for (let d = 0; d < 999; d++) zones += line[3 + d * 2];
    if (!/^[0-9A]+$/.test(zones)) throw new Error(`Origin ${line.slice(0, 3)} has zones that aren't digits: this isn't the Format2 zone chart file.`);
    origins[line.slice(0, 3)] = zones;
  }
  if (Object.keys(origins).length < 100) throw new Error("This doesn't look like the USPS zone chart: Format2.txt should have a row for each of about 930 origin ZIP prefixes.");
  return { effectiveDate, origins };
}

/** The 3-digit prefix of a ZIP, or null. Pure. */
export const zip3 = (zip: string | null | undefined): string | null => {
  const m = /^\s*(\d{3})/.exec(String(zip ?? ""));
  return m && m[1] !== "000" ? m[1] : null;
};

/**
 * The USPS zone from an origin ZIP to a destination ZIP (or prefix): 2–9, zone 1 counted as 2 (this tool's zones
 * start at 2), null for offshore (zone 10), an unused prefix or one the chart doesn't have. Pure.
 */
export function uspsZone(chart: Pick<ZoneChart, "origins"> | null | undefined, originZip: string, destZip: string | null | undefined): number | null {
  const o = zip3(originZip), d = zip3(destZip);
  if (!chart || !o || !d) return null;
  const c = chart.origins[o]?.[Number(d) - 1];
  if (!c || !/[1-9]/.test(c)) return null;
  return Math.max(2, Number(c));
}

/** For each USPS zone 2–8 from an origin, the destination prefixes in it. Pure. */
export function prefixesByZone(chart: Pick<ZoneChart, "origins">, originZip: string): Record<number, string[]> {
  const out: Record<number, string[]> = {};
  const row = chart.origins[zip3(originZip) ?? ""];
  if (!row) return out;
  for (let d = 1; d <= 999; d++) {
    const z = uspsZone(chart, originZip, String(d).padStart(3, "0"));
    if (z != null && z <= 8) (out[z] ??= []).push(String(d).padStart(3, "0"));
  }
  return out;
}

let cache: { at: number; chart: ZoneChart | null } | null = null;
const CACHE_MS = 10 * 60_000;

/** The uploaded chart (the newest), cached for a few minutes. */
export async function loadZoneChart(): Promise<ZoneChart | null> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.chart;
  const row = await prisma.uspsZoneChart.findFirst({ orderBy: { createdAt: "desc" }, select: { effectiveDate: true, origins: true } });
  const chart = row ? { effectiveDate: row.effectiveDate?.toISOString().slice(0, 10) ?? null, origins: row.origins as Record<string, string> } : null;
  cache = { at: Date.now(), chart };
  return chart;
}

export function clearZoneChartCache() {
  cache = null;
}

/** A chart older than this is flagged in Settings: USPS updates the matrix, so the newest should be uploaded. */
export const ZONE_CHART_STALE_DAYS = 365;

/** What Settings shows about the uploaded chart (null: none uploaded). */
export async function zoneChartInfo(now = Date.now()) {
  const zc = await prisma.uspsZoneChart.findFirst({ orderBy: { createdAt: "desc" }, select: { fileName: true, effectiveDate: true, createdAt: true, uploadedBy: true, origins: true } });
  if (!zc) return null;
  const ageDays = (now - (zc.effectiveDate ?? zc.createdAt).getTime()) / 86_400_000;
  return { fileName: zc.fileName, effectiveDate: zc.effectiveDate?.toISOString().slice(0, 10) ?? null, uploadedAt: zc.createdAt.toISOString(), uploadedBy: zc.uploadedBy, origins: Object.keys(zc.origins as object).length, stale: ageDays > ZONE_CHART_STALE_DAYS };
}
