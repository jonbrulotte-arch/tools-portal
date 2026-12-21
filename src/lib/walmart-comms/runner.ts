import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSetting, type WalmartCommsSettings } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { errorMessage } from "@/lib/api";
import { zonedParts } from "@/lib/timezone";
import { walmartCreds, walmartPaged, walmartRequest, type WalmartCreds } from "@/lib/walmart-comms/client";
import {
  RETURN_STATUS,
  detectCancelled,
  detectCreated,
  detectNotAcknowledged,
  detectPerformanceRisk,
  detectReturns,
  detectShipDue,
  detectCancelRequested,
  diffBuyBox,
  diffItems,
  pickItems,
  pickMetric,
  pickOrders,
  pickPricing,
  pickReturns,
  weeklyScorecard,
  type MetricSummary,
  type NewEvent,
  type Order,
  type ReturnStage,
} from "@/lib/walmart-comms/detect";
import { alertAfterCheck, decideWalmartAlerts, deliverPending, type AlertState } from "@/lib/walmart-comms/notify";
import { PERFORMANCE_METRICS, WALMART_EVENT_TYPES, WALMART_SOURCES, type RiskLevel, type WalmartSource } from "@/lib/walmart-comms/types";

// One check: poll each due source on Walmart's API, store new events (each once, by its dedupe key), then email
// what's due. Orders and returns run every check (from the last successful one, with a 30-minute overlap), items
// hourly, seller performance and Buy Box once a day. A source's first successful check only records where things
// stand, so turning the tool on doesn't email the past; orders that need action now (not acknowledged, due to
// ship) and performance already at risk are reported at once.

export type WalmartTrigger = "SCHEDULE" | "MANUAL";
type Actor = { id: string | null; email: string };
export const WALMART_SCHEDULE_ACTOR: Actor = { id: null, email: "walmart-comms schedule" };
const OVERLAP_MS = 30 * 60_000;
const ITEMS_EVERY_MS = 55 * 60_000;
/** Item scans stop after this many pages of 200. */
const ITEM_PAGES = 100;
const PRICING_PAGES = 100;
/** The email step is tracked like a source, so failure alerts cover it. */
const EMAIL_SOURCE = "email";
const SOURCE_NAMES: Record<string, string> = { ...Object.fromEntries(WALMART_SOURCES.map((x) => [x.key, x.label])), [EMAIL_SOURCE]: "Sending notification emails" };

export type SourceResult = { source: WalmartSource; ok: boolean; found: number; error: string | null; baseline: boolean };
export type CheckResult = { results: SourceResult[]; emailError: string | null };

const g = globalThis as unknown as { __walmartCommsRunning?: boolean };
export const walmartCheckRunning = () => !!g.__walmartCommsRunning;

/** Sources with at least one notification type not set to off. */
export function activeSources(s: WalmartCommsSettings): Set<WalmartSource> {
  return new Set(WALMART_EVENT_TYPES.filter((t) => s.types[t.key].delivery !== "off").map((t) => t.source));
}

/** Which sources this check reads. A manual check reads every active source. */
export function dueSources(s: WalmartCommsSettings, checks: Map<string, { lastCheckedAt: Date | null; lastSuccessAt: Date | null }>, now: Date, trigger: WalmartTrigger): WalmartSource[] {
  const active = activeSources(s);
  const today = zonedParts(now, s.schedule.timezone);
  return WALMART_SOURCES.map((x) => x.key).filter((src) => {
    if (!active.has(src)) return false;
    if (trigger === "MANUAL" || src === "orders" || src === "returns") return true;
    const c = checks.get(src);
    if (src === "items") return !c?.lastCheckedAt || now.getTime() - c.lastCheckedAt.getTime() >= ITEMS_EVERY_MS;
    // daily: from the set hour, once that day (a failure is tried again at the next check)
    const doneToday = c?.lastSuccessAt && zonedParts(c.lastSuccessAt, s.schedule.timezone).date === today.date;
    return today.hour >= s.schedule.dailyHour && !doneToday;
  });
}

/** Stores new events (with the type's current delivery); returns how many were new. */
export async function storeEvents(s: WalmartCommsSettings, events: NewEvent[]): Promise<number> {
  if (!events.length) return 0;
  const created = await prisma.walmartEvent.createManyAndReturn({
    data: events.map((e) => ({
      type: e.type,
      dedupeKey: e.dedupeKey.slice(0, 300),
      occurredAt: e.occurredAt,
      title: e.title.slice(0, 300),
      po: e.po || null,
      customerOrderId: e.customerOrderId || null,
      returnOrderId: e.returnOrderId || null,
      sku: e.sku || null,
      data: { details: e.details } as unknown as Prisma.InputJsonValue,
      delivery: s.types[e.type].delivery,
    })),
    skipDuplicates: true,
    select: { id: true },
  });
  return created.length;
}

const iso = (d: Date) => d.toISOString();

async function checkOrders(c: WalmartCreds, s: WalmartCommsSettings, since: Date | null, now: Date): Promise<NewEvent[]> {
  const tz = s.schedule.timezone;
  const events: NewEvent[] = [];
  let changedRows: Order[] = [];
  if (since) {
    const changed = await walmartPaged(c, "/v3/orders", { lastModifiedStartDate: iso(new Date(since.getTime() - OVERLAP_MS)), limit: 200 }, pickOrders);
    changedRows = changed.rows;
    events.push(...detectCancelled(changed.rows, now));
    events.push(...detectCreated(changed.rows.filter((o) => o.orderDate && o.orderDate.getTime() >= since.getTime() - OVERLAP_MS), tz));
  }
  const hours = s.thresholds.notAckHours;
  // every open order is read (not only those old enough or due), so a customer's cancel request is seen on any of them
  const created = await walmartPaged(c, "/v3/orders", { status: "Created", createdStartDate: iso(new Date(now.getTime() - 10 * 86_400_000)), limit: 200 }, pickOrders);
  events.push(...detectNotAcknowledged(created.rows, now, hours, tz));
  const acked = await walmartPaged(c, "/v3/orders", { status: "Acknowledged", createdStartDate: iso(new Date(now.getTime() - 30 * 86_400_000)), limit: 200 }, pickOrders);
  events.push(...detectShipDue(acked.rows, now, tz));
  const open = new Map([...changedRows, ...created.rows, ...acked.rows].map((o) => [o.po, o]));
  events.push(...detectCancelRequested([...open.values()], now, tz));
  return events;
}

/** Walmart's own example format, 2020-03-16T10:30:15Z (no milliseconds). */
const isoSeconds = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/** GET /v3/returns filters for one stage: modified from the last success (less the overlap) up to now, both ends given. */
export function returnsQuery(stage: ReturnStage, since: Date, now: Date) {
  return { status: RETURN_STATUS[stage], returnLastModifiedStartDate: isoSeconds(new Date(since.getTime() - OVERLAP_MS)), returnLastModifiedEndDate: isoSeconds(now), limit: 200 };
}

async function checkReturns(c: WalmartCreds, s: WalmartCommsSettings, since: Date | null, now: Date): Promise<NewEvent[]> {
  if (!since) return [];
  const events: NewEvent[] = [];
  for (const stage of Object.keys(RETURN_STATUS) as ReturnStage[]) {
    const params = returnsQuery(stage, since, now);
    const r = await walmartPaged(c, "/v3/returns", params, pickReturns).catch((err: Error & { status?: number }) => {
      // a rejected request: say what was sent (names and the date format, not the values, so the error stays the
      // same from one check to the next and the failure alert isn't sent again)
      if (err.status !== 400) throw err;
      throw Object.assign(new Error(`${err.message} Sent: ${Object.keys(params).join(", ")}; dates like ${params.returnLastModifiedEndDate.replace(/\d/g, "0")}.`), { status: err.status });
    });
    events.push(...detectReturns(r.rows, stage, now, s.schedule.timezone));
  }
  return events;
}

/** Writes the watched item flags (only SKUs with a flag are kept). */
async function saveItemFlags(update: (sku: string) => Prisma.WalmartItemStateUpsertArgs["update"] | null, skus: string[], create: (sku: string) => Prisma.WalmartItemStateUncheckedCreateInput) {
  for (const sku of skus) {
    const u = update(sku);
    if (u) await prisma.walmartItemState.upsert({ where: { sku }, update: u, create: create(sku) });
  }
  await prisma.walmartItemState.deleteMany({ where: { unpublished: false, outOfStock: false, lowBuyBox: false } });
}

async function checkItems(c: WalmartCreds, baseline: boolean, now: Date): Promise<NewEvent[]> {
  const [unpub, oos, prev] = await Promise.all([
    walmartPaged(c, "/v3/items", { publishedStatus: "UNPUBLISHED", limit: 200 }, pickItems, ITEM_PAGES),
    walmartPaged(c, "/v3/items", { publishedStatus: "PUBLISHED", availability: "Out_of_stock", limit: 200 }, pickItems, ITEM_PAGES),
    prisma.walmartItemState.findMany(),
  ]);
  // a scan cut short can't tell what was fixed: don't report "no longer" changes from it
  const prevFlags = prev.map((p) => ({ sku: p.sku, productName: p.productName, unpublished: p.unpublished, unpublishedReasons: p.unpublishedReasons, outOfStock: p.outOfStock }));
  const { events, next } = diffItems(prevFlags, unpub.rows, oos.rows, iso(now).slice(0, 16), now);
  const byKey = new Map(next.map((n) => [n.sku, n]));
  const skus = [...new Set([...prev.map((p) => p.sku), ...byKey.keys()])];
  await saveItemFlags(
    (sku) => {
      const n = byKey.get(sku);
      if (!n && (unpub.truncated || oos.truncated)) return null;
      return { productName: n?.productName ?? undefined, unpublished: !!n?.unpublished, unpublishedReasons: n?.unpublishedReasons ?? [], outOfStock: !!n?.outOfStock };
    },
    skus,
    (sku) => ({ sku, productName: byKey.get(sku)?.productName ?? null, unpublished: !!byKey.get(sku)?.unpublished, unpublishedReasons: byKey.get(sku)?.unpublishedReasons ?? [], outOfStock: !!byKey.get(sku)?.outOfStock }),
  );
  const truncated = unpub.truncated || oos.truncated;
  return baseline ? [] : events.filter((e) => !truncated || (e.type !== "ITEM_REPUBLISHED" && e.type !== "ITEM_BACK_IN_STOCK"));
}

async function checkBuyBox(c: WalmartCreds, s: WalmartCommsSettings, baseline: boolean, now: Date): Promise<NewEvent[]> {
  const rows = [];
  let pages = 1;
  for (let page = 0; page < Math.min(pages, PRICING_PAGES); page++) {
    const r = pickPricing(await walmartRequest(c, "POST", "/v3/price/getPricingInsights", { pageNumber: page }));
    rows.push(...r.rows);
    pages = r.totalPages;
    if (!r.rows.length) break;
  }
  const prev = await prisma.walmartItemState.findMany({ where: { lowBuyBox: true }, select: { sku: true } });
  const { events, low } = diffBuyBox(new Set(prev.map((p) => p.sku)), rows, s.thresholds.buyBoxMinWinRate, iso(now).slice(0, 10), now);
  await saveItemFlags(
    (sku) => ({ lowBuyBox: low.has(sku), buyBoxWinRate: low.get(sku) ?? null }),
    [...new Set([...prev.map((p) => p.sku), ...low.keys()])],
    (sku) => ({ sku, lowBuyBox: low.has(sku), buyBoxWinRate: low.get(sku) ?? null }),
  );
  return baseline ? [] : events;
}

type PerfState = { levels?: Record<string, RiskLevel>; lastWeekly?: string };

async function checkPerformance(c: WalmartCreds, s: WalmartCommsSettings, state: PerfState, now: Date): Promise<{ events: NewEvent[]; state: PerfState }> {
  const metrics: MetricSummary[] = [];
  const errors: string[] = [];
  for (const m of PERFORMANCE_METRICS) {
    try {
      metrics.push(pickMetric(m, await walmartRequest(c, "GET", `${m.path}?reportDuration=30`)));
    } catch (err) {
      // a metric this account can't read (or Walmart retired) shouldn't hide the others
      errors.push(`${m.label}: ${errorMessage(err)}`);
    }
  }
  if (!metrics.length) throw new Error(errors[0] ?? "No seller performance metrics could be read.");
  const p = zonedParts(now, s.schedule.timezone);
  const events = detectPerformanceRisk(state.levels ?? {}, metrics, p.date, now);
  const next: PerfState = { levels: Object.fromEntries(metrics.filter((m) => m.risk).map((m) => [m.metric, m.risk!])), lastWeekly: state.lastWeekly };
  if (s.types.PERFORMANCE_WEEKLY.delivery !== "off" && p.weekday === s.schedule.weeklyDay && state.lastWeekly !== p.date) {
    events.push(weeklyScorecard(metrics, p.date, now));
    next.lastWeekly = p.date;
  }
  return { events, state: next };
}

/** Runs one check. Throws when the API keys aren't set or a check is already running. */
export async function runWalmartCheck(trigger: WalmartTrigger, actor: Actor = WALMART_SCHEDULE_ACTOR, now = new Date()): Promise<CheckResult> {
  if (g.__walmartCommsRunning) throw new Error("A check is already running. Try again in a minute.");
  g.__walmartCommsRunning = true;
  try {
    const s = await getSetting("walmartComms");
    const creds = walmartCreds(s);
    const all = [...WALMART_SOURCES.map((x) => x.key), EMAIL_SOURCE];
    await prisma.walmartCheck.createMany({ data: all.map((source) => ({ source })), skipDuplicates: true });
    const before = await prisma.walmartCheck.findMany({ where: { source: { in: all } } });
    const checks = new Map(before.map((b) => [b.source, b]));
    const results: SourceResult[] = [];

    for (const source of dueSources(s, checks, now, trigger)) {
      const c = checks.get(source)!;
      const baseline = !c.baselineDone;
      try {
        let events: NewEvent[] = [];
        let state: Prisma.InputJsonValue | undefined;
        if (source === "orders") events = await checkOrders(creds, s, baseline ? null : c.lastSuccessAt, now);
        else if (source === "returns") events = await checkReturns(creds, s, baseline ? null : c.lastSuccessAt, now);
        else if (source === "items") events = await checkItems(creds, baseline, now);
        else if (source === "buybox") events = await checkBuyBox(creds, s, baseline, now);
        else {
          const r = await checkPerformance(creds, s, (c.state ?? {}) as PerfState, now);
          events = r.events;
          state = r.state as Prisma.InputJsonValue;
        }
        const found = await storeEvents(s, events);
        await prisma.walmartCheck.update({ where: { source }, data: { lastCheckedAt: now, lastSuccessAt: now, lastError: null, failingSince: null, baselineDone: true, ...(state ? { state } : {}) } });
        results.push({ source, ok: true, found, error: null, baseline });
      } catch (err) {
        const error = errorMessage(err).slice(0, 2000);
        await prisma.walmartCheck.update({ where: { source }, data: { lastCheckedAt: now, lastError: error, failingSince: c.failingSince ?? now } });
        results.push({ source, ok: false, found: 0, error, baseline });
      }
    }

    const emailError = await deliverPending(s, now).catch((err: unknown) => errorMessage(err));
    const email = checks.get(EMAIL_SOURCE)!;
    await prisma.walmartCheck.update({ where: { source: EMAIL_SOURCE }, data: emailError ? { lastCheckedAt: now, lastError: emailError, failingSince: email.failingSince ?? now } : { lastCheckedAt: now, lastSuccessAt: now, lastError: null, failingSince: null } });

    // failure alerts after scheduled checks only (a manual check shows its result on screen)
    if (trigger === "SCHEDULE") {
      const states: AlertState[] = before.map((b) => ({ source: b.source, name: SOURCE_NAMES[b.source] ?? b.source, lastError: b.lastError, failingSince: b.failingSince, failureAlertedAt: b.failureAlertedAt }));
      const outcomes = [...results.map((r) => ({ source: r.source, error: r.error })), { source: EMAIL_SOURCE, error: emailError }];
      await alertAfterCheck(s, decideWalmartAlerts(states, outcomes, now), now);
    }

    await prisma.walmartEvent.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - s.retentionDays * 86_400_000) } } });
    const found = results.reduce((n, r) => n + r.found, 0);
    if (trigger === "MANUAL" || found || results.some((r) => !r.ok) || emailError) {
      await logAudit({
        action: "walmart_comms.checked",
        category: "TOOL",
        actorId: actor.id,
        actorEmail: actor.email,
        success: results.every((r) => r.ok) && !emailError,
        metadata: { trigger, results, emailError },
        ...(actor.id ? {} : { ip: null, userAgent: null }),
      });
    }
    return { results, emailError };
  } finally {
    g.__walmartCommsRunning = false;
  }
}

/** Called every 5 minutes by the scheduler: checks when the schedule is on, the keys are set and the interval is up. */
export async function runScheduledWalmartComms(now = new Date()) {
  const s = await getSetting("walmartComms");
  if (!s.schedule.enabled || !s.api.encClientId || !s.api.encClientSecret || g.__walmartCommsRunning) return null;
  const last = await prisma.walmartCheck.findUnique({ where: { source: "orders" }, select: { lastCheckedAt: true } });
  if (last?.lastCheckedAt && now.getTime() - last.lastCheckedAt.getTime() < (s.schedule.intervalMinutes - 1) * 60_000) return null;
  return runWalmartCheck("SCHEDULE", WALMART_SCHEDULE_ACTOR, now);
}
