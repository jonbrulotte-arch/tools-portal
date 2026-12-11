import { inflateRawSync } from "node:zlib";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";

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

const US_COUNTRY = new Set(["", "US", "USA", "UNITED STATES", "UNITED STATES OF AMERICA"]);

/**
 * A destination's 3-digit US ZIP prefix, or null: for a US address (blank country counts as US) with a 5- or 9-digit
 * ZIP. A 4- or 8-digit one lost its leading zero in Excel and is padded. Foreign postal codes (e.g. "2676BH",
 * "1300", "264400") give null, not a US prefix that happens to share their digits. Pure.
 */
export function usZip3(zip: string | null | undefined, country?: string | null): string | null {
  if (!US_COUNTRY.has(String(country ?? "").trim().toUpperCase())) return null;
  const raw = String(zip ?? "").trim();
  if (!/^\d+([- ]\d+)?$/.test(raw)) return null;
  const digits = raw.replace(/[- ]/g, "");
  const full = digits.length === 4 || digits.length === 8 ? `0${digits}` : digits;
  if (full.length !== 5 && full.length !== 9) return null;
  return zip3(full);
}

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

/** What Settings shows about the chart (null: none uploaded or fetched). */
export async function zoneChartInfo(now = Date.now()) {
  const zc = await prisma.uspsZoneChart.findFirst({ orderBy: { createdAt: "desc" }, select: { fileName: true, effectiveDate: true, createdAt: true, uploadedBy: true, origins: true, refreshedAt: true, refreshResult: true } });
  if (!zc) return null;
  // a recent refresh means the chart is current, however old USPS's effective date is
  const ageDays = (now - (zc.refreshedAt ?? zc.effectiveDate ?? zc.createdAt).getTime()) / 86_400_000;
  return {
    fileName: zc.fileName,
    effectiveDate: zc.effectiveDate?.toISOString().slice(0, 10) ?? null,
    uploadedAt: zc.createdAt.toISOString(),
    uploadedBy: zc.uploadedBy,
    origins: Object.keys(zc.origins as object).length,
    stale: ageDays > ZONE_CHART_STALE_DAYS,
    refreshedAt: zc.refreshedAt?.toISOString() ?? null,
    refreshResult: (zc.refreshResult as RefreshResult | null) ?? null,
  };
}

// ─── USPS's online Domestic Zone Chart ──────────────────────────────────────
// postcalc.usps.com/DomesticZoneChart returns one origin prefix's current chart as JSON: ranges of destination
// prefixes and their zone. No newer Format2 file is published, so this keeps our warehouses' rows current.

export const USPS_LOOKUP_BASE = "https://postcalc.usps.com";
/** Offshore destinations (zone 10 in the matrix): kept outside zones 2–8 like the uploaded file does. */
const OFFSHORE = /^(00[6-9]|96[7-9]|99[5-9])$/;

type LookupCell = { ZipCodes?: string; Zone?: string };
export type LookupResponse = { ZIPCodeError?: string; ShippingDateError?: string; PageError?: string; EffectiveDate?: string; Column0?: LookupCell[]; Column1?: LookupCell[]; Column2?: LookupCell[]; Column3?: LookupCell[] };

/** The lookup's JSON as a Format2-style row (999 zone characters, "0" where USPS lists none). Pure. */
export function parseLookupChart(json: LookupResponse): { effectiveDate: string | null; row: string } {
  const err = [json.ZIPCodeError, json.ShippingDateError, json.PageError].filter(Boolean).join(" ");
  if (err) throw new Error(`USPS's zone chart returned an error: ${err}`);
  const zones = Array<string>(999).fill("0");
  let listed = 0;
  for (const cell of [json.Column0, json.Column1, json.Column2, json.Column3].flat()) {
    const parts = String(cell?.ZipCodes ?? "").split(/-+/).map((x) => x.trim());
    const zone = String(cell?.Zone ?? "").replace(/\D/g, "");
    // 5-digit entries are exceptions inside a prefix (military, Freely Associated States): not used
    if (!parts.every((x) => /^\d{3}$/.test(x)) || !/^\d{1,2}$/.test(zone)) continue;
    const from = Number(parts[0]), to = Number(parts[parts.length - 1]);
    for (let d = from; d <= to && d <= 999; d++) {
      const prefix = String(d).padStart(3, "0");
      zones[d - 1] = OFFSHORE.test(prefix) || Number(zone) >= 10 ? "A" : zone;
      listed++;
    }
  }
  if (listed < 900) throw new Error(`USPS's zone chart listed only ${listed} destination prefixes; expected about 930.`);
  const d = json.EffectiveDate ? new Date(`${json.EffectiveDate} 12:00 UTC`) : null;
  return { effectiveDate: d && !isNaN(+d) ? d.toISOString().slice(0, 10) : null, row: zones.join("") };
}

/** Destination prefixes in zones 2–8 whose zone differs between two rows. Pure. */
export function changedPrefixes(before: string | undefined, after: string): number {
  if (!before) return 0;
  let n = 0;
  for (let i = 0; i < 999; i++) {
    const a = before[i], b = after[i];
    if (a !== b && (/[2-8]/.test(a ?? "") || /[2-8]/.test(b))) n++;
  }
  return n;
}

const lookupDate = (now: Date) => now.toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" });

/** One origin prefix's current chart from USPS. */
export async function fetchLookupChart(prefix: string, now = new Date()) {
  const url = `${process.env.USPS_ZONE_LOOKUP_BASE ?? USPS_LOOKUP_BASE}/DomesticZoneChart/GetZoneChart?zipCode3Digit=${encodeURIComponent(prefix)}&shippingDate=${encodeURIComponent(lookupDate(now))}`;
  const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (compatible; zone-chart-refresh)" }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`USPS's zone chart answered ${res.status} ${res.statusText}`.trim());
  const body = (await res.json().catch(() => null)) as LookupResponse | null;
  if (!body) throw new Error("USPS's zone chart didn't return data.");
  return parseLookupChart(body);
}

/** Per warehouse: how many destination prefixes changed zone (zones 2–8), or why it couldn't be refreshed. */
export type RefreshResult = { attemptedAt: string; effectiveDate: string | null; warehouses: { code: string; name: string; prefix: string; changed?: number; added?: boolean; error?: string }[] };

type Actor = { id: string | null; email: string };
export const ZONE_REFRESH_ACTOR: Actor = { id: null, email: "USPS zone chart refresh" };

/**
 * Fetches each warehouse's current chart from USPS and saves it into the stored chart, keeping every other origin's
 * row (from an uploaded matrix). Without a chart yet, it creates one with our warehouses only.
 */
export async function refreshZoneChartFromUsps(actor: Actor, now = new Date()): Promise<RefreshResult> {
  const s = await getSetting("shippingRates");
  const current = await prisma.uspsZoneChart.findFirst({ orderBy: { createdAt: "desc" } });
  const origins = { ...((current?.origins as Record<string, string> | undefined) ?? {}) };
  const result: RefreshResult = { attemptedAt: now.toISOString(), effectiveDate: null, warehouses: [] };
  const seen = new Set<string>();
  for (const o of s.origins) {
    const prefix = zip3(o.zip);
    if (!prefix || seen.has(prefix)) continue;
    seen.add(prefix);
    try {
      const got = await fetchLookupChart(prefix, now);
      result.warehouses.push({ code: o.code, name: o.name, prefix, changed: changedPrefixes(origins[prefix], got.row), ...(origins[prefix] ? {} : { added: true }) });
      origins[prefix] = got.row;
      result.effectiveDate ??= got.effectiveDate;
    } catch (err) {
      result.warehouses.push({ code: o.code, name: o.name, prefix, error: err instanceof Error ? err.message : String(err) });
    }
  }
  const ok = result.warehouses.some((w) => !w.error);
  const effectiveDate = ok && result.effectiveDate ? new Date(`${result.effectiveDate}T00:00:00Z`) : undefined;
  const data = { refreshResult: result as unknown as Prisma.InputJsonValue, ...(ok ? { refreshedAt: now, origins: origins as Prisma.InputJsonValue } : {}), ...(effectiveDate ? { effectiveDate } : {}) };
  if (current) await prisma.uspsZoneChart.update({ where: { id: current.id }, data });
  else if (ok) await prisma.uspsZoneChart.create({ data: { ...data, origins: origins as Prisma.InputJsonValue, fileName: "USPS online zone chart", uploadedById: actor.id, uploadedBy: actor.email } });
  clearZoneChartCache();
  await logAudit({
    action: "shipping.usps_zone_chart_refreshed",
    category: "TOOL",
    actorId: actor.id,
    actorEmail: actor.email,
    success: ok && result.warehouses.every((w) => !w.error),
    metadata: result as unknown as Record<string, unknown>,
  });
  return result;
}

/**
 * Monthly: the first hourly tick on or after the 2nd (Pacific), when the last successful refresh is over 25 days old.
 * After a failed attempt it waits a day before trying again.
 */
export async function runScheduledZoneRefresh(now = new Date()) {
  const day = Number(now.toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", day: "numeric" }));
  if (day < 2) return null;
  const last = await prisma.uspsZoneChart.findFirst({ orderBy: { createdAt: "desc" }, select: { refreshedAt: true, refreshResult: true } });
  if (last?.refreshedAt && now.getTime() - last.refreshedAt.getTime() < 25 * 86_400_000) return null;
  const tried = (last?.refreshResult as RefreshResult | null)?.attemptedAt;
  if (tried && now.getTime() - new Date(tried).getTime() < 86_400_000) return null;
  return refreshZoneChartFromUsps(ZONE_REFRESH_ACTOR, now);
}
