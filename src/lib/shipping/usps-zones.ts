import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { isDue, zonedParts } from "@/lib/timezone";

// The USPS zone from each of our warehouses' 3-digit origin ZIP prefix to every 3-digit destination prefix, read
// from USPS's online Domestic Zone Chart (see refreshZoneChartFromUsps below). Stored like USPS's Format2 matrix:
// one row per origin prefix, a zone character per destination prefix 001–999 ("0" none, "A" offshore).

/** Origin prefix → 999 zone characters (destination prefix NNN at index NNN − 1). */
export type ZoneChart = { effectiveDate: string | null; origins: Record<string, string> };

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

/** The stored chart (the newest), cached for a few minutes. */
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

/** A chart not refreshed for longer than this is flagged in Settings. */
export const ZONE_CHART_STALE_DAYS = 365;

/** What Settings shows about the chart (null: none fetched yet). */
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
    originPrefixes: Object.keys(zc.origins as object).sort(),
    stale: ageDays > ZONE_CHART_STALE_DAYS,
    refreshedAt: zc.refreshedAt?.toISOString() ?? null,
    refreshResult: (zc.refreshResult as RefreshResult | null) ?? null,
  };
}

// ─── USPS's online Domestic Zone Chart ──────────────────────────────────────
// postcalc.usps.com/DomesticZoneChart returns one origin prefix's current chart as JSON: ranges of destination
// prefixes and their zone.

export const USPS_LOOKUP_BASE = "https://postcalc.usps.com";
/** Offshore destinations (zone 10 in USPS's matrix): kept outside zones 2–8. */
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
export type RefreshResult = { attemptedAt: string; durationMs?: number; effectiveDate: string | null; warehouses: { code: string; name: string; prefix: string; changed?: number; added?: boolean; error?: string }[] };

type Actor = { id: string | null; email: string };
export const ZONE_REFRESH_ACTOR: Actor = { id: null, email: "USPS zone chart refresh" };

/**
 * Fetches each warehouse's current chart from USPS and saves it into the stored chart (other rows already stored
 * are kept). Without a chart yet, it creates one with our warehouses.
 */
export async function refreshZoneChartFromUsps(actor: Actor, now = new Date()): Promise<RefreshResult> {
  const started = Date.now();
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
  result.durationMs = Date.now() - started;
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
 * On the schedule in Settings (Settings → USPS zone chart; default the 2nd of each month, 3 AM Pacific). After an
 * attempt where every warehouse failed, it tries again at the same hour each following day until one succeeds.
 */
export async function runScheduledZoneRefresh(now = new Date()) {
  const s = (await getSetting("shippingRates")).zoneRefresh;
  if (!s.enabled) return null;
  if (isDue(s, now)) return refreshZoneChartFromUsps(ZONE_REFRESH_ACTOR, now);
  const last = await prisma.uspsZoneChart.findFirst({ orderBy: { createdAt: "desc" }, select: { refreshedAt: true, refreshResult: true } });
  const r = last?.refreshResult as RefreshResult | null | undefined;
  const failed = r && r.warehouses.length > 0 && r.warehouses.every((w) => w.error) && (!last?.refreshedAt || last.refreshedAt.getTime() < new Date(r.attemptedAt).getTime());
  const retry = failed && zonedParts(now, s.timezone).hour === s.hour && now.getTime() - new Date(r.attemptedAt).getTime() >= 20 * 3_600_000;
  return retry ? refreshZoneChartFromUsps(ZONE_REFRESH_ACTOR, now) : null;
}
