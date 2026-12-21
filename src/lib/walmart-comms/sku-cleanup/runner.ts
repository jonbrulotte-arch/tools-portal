import { prisma } from "@/lib/prisma";
import { getSetting, type WalmartSkuCleanupSettings } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { errorMessage } from "@/lib/api";
import { isDue } from "@/lib/timezone";
import { readSalsifyValues } from "@/lib/salsify";
import { walmartCreds, walmartRequest } from "@/lib/walmart-comms/client";
import { ReportWaitEnded, waitForItemReport } from "@/lib/walmart-comms/item-report";
import { resolveWalmartSalsifyKey } from "@/lib/walmart-comms/item-sync/runner";
import type { ItemRow } from "@/lib/walmart-comms/item-sync/plan";
import { activeRows, isDiscontinued, overLimit, overLimitMessage } from "@/lib/walmart-comms/sku-cleanup/plan";

// SKU Clean Up: Walmart listings still in the assortment (Lifecycle ACTIVE) whose Salsify status is Discontinued are
// retired (Walmart's API has no unpublish; retiring removes the listing, within 48 hours). A scan lists them; in
// Review a person retires the ones they pick, in Live the run retires them itself unless it finds more than its
// limit. Each SKU's Salsify status is read again just before it's retired. Salsify organization and key are Item ID
// Sync's.

export type Actor = { id: string | null; email: string };
export const CLEANUP_SCHEDULE_ACTOR: Actor = { id: null, email: "SKU Clean Up schedule" };
export const STALL_MS = 30 * 60 * 1000;
/** A SKU retired this recently isn't retired again (the report can still list it as active for up to 48 hours). */
export const PENDING_MS = 7 * 86_400_000;
/** Between two retire calls. */
const RETIRE_GAP_MS = 500;
const PROGRESS_EVERY_MS = 5000;
const CONCURRENCY = 4;
const KEEP_RUNS = 30;

type Wait = (ms: number) => Promise<unknown>;
const sleep: Wait = (ms) => new Promise((r) => setTimeout(r, ms));
class RunStopped extends Error {}

export type Upload = { fileName: string; rows: ItemRow[] };
export type ScanOptions = { actor: Actor; trigger: "schedule" | "manual"; upload?: Upload; wait?: Wait };

const ACTIVE = { in: ["WAITING_REPORT", "RUNNING"] as ("WAITING_REPORT" | "RUNNING")[] };

function audit(actor: Actor, action: string, success: boolean, runId: string, metadata: Record<string, unknown>) {
  return logAudit({ action, category: "TOOL", actorId: actor.id, actorEmail: actor.email, success, targetType: "WalmartCleanupRun", targetId: runId, metadata, ...(actor.id ? {} : { ip: null, userAgent: null }) });
}

async function salsifyContext(actor: Actor) {
  const sync = await getSetting("walmartItemSync");
  const orgId = sync.orgId.trim();
  if (!orgId) throw new Error("The Salsify organization ID isn't set (Item ID Sync → Settings).");
  return { orgId, key: await resolveWalmartSalsifyKey(sync, actor) };
}

/** Retries a Salsify read when Salsify is busy (429 / 5xx / no answer). */
async function retrying<T>(fn: () => Promise<T>, wait: Wait): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= 3 || !/\b(429|5\d\d)\b|didn't answer|Couldn't connect/.test(errorMessage(err))) throw err;
      await wait([2000, 10_000, 30_000][attempt]);
    }
  }
}

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

export async function failStalledCleanupRuns(now = new Date()) {
  const stalled = await prisma.walmartCleanupRun.findMany({ where: { status: ACTIVE, updatedAt: { lt: new Date(now.getTime() - STALL_MS) } }, select: { id: true } });
  if (!stalled.length) return;
  const ids = stalled.map((r) => r.id);
  await prisma.walmartCleanupItem.updateMany({ where: { runId: { in: ids }, status: "RETIRING" }, data: { status: "FOUND", detail: "Interrupted while retiring: it may have been retired; check Walmart" } });
  await prisma.walmartCleanupRun.updateMany({ where: { id: { in: ids } }, data: { status: "FAILED", error: "Stopped responding (no progress for 30 minutes)", phase: null, progress: null, finishedAt: now } });
}

/** At startup: a scan waiting for Walmart's report carries on waiting; any other unfinished run is marked failed. */
export async function recoverCleanupRuns() {
  await prisma.walmartCleanupItem.updateMany({ where: { status: "RETIRING" }, data: { status: "FOUND", detail: "Interrupted while retiring: it may have been retired; check Walmart" } });
  await prisma.walmartCleanupRun.updateMany({ where: { OR: [{ status: "RUNNING" }, { status: "WAITING_REPORT", reportRequestId: null }] }, data: { status: "FAILED", error: "Interrupted (the server restarted)", phase: null, progress: null, finishedAt: new Date() } });
  for (const run of await prisma.walmartCleanupRun.findMany({ where: { status: "WAITING_REPORT" } })) {
    const actor = { id: run.startedById, email: run.startedBy ?? CLEANUP_SCHEDULE_ACTOR.email };
    void getSetting("walmartSkuCleanup")
      .then((s) => executeScan(run.id, { ...s, mode: run.mode }, { actor, trigger: run.trigger === "schedule" ? "schedule" : "manual" }, run.reportRequestId))
      .catch((err) => console.error("[sku-cleanup] resume", run.id, errorMessage(err)));
  }
}

/** Ends a run: one waiting for its report ends now; a scan or retiring ends at its next check. */
export async function stopCleanupRun(runId: string, actor: Actor) {
  const run = await prisma.walmartCleanupRun.findUnique({ where: { id: runId } });
  if (!run) throw new Error("Run not found");
  if (run.status !== "RUNNING" && run.status !== "WAITING_REPORT") throw new Error("This run has already finished.");
  const now = run.status === "WAITING_REPORT" || run.updatedAt.getTime() < Date.now() - STALL_MS;
  if (now && run.status === "RUNNING") await prisma.walmartCleanupItem.updateMany({ where: { runId, status: "RETIRING" }, data: { status: "FOUND" } });
  await prisma.walmartCleanupRun.update({
    where: { id: runId },
    data: now ? { status: "FAILED", error: `Stopped by ${actor.email}${run.status === "WAITING_REPORT" ? " while waiting for Walmart's report" : " (it had stopped responding)"}`, phase: null, progress: null, stopRequestedBy: actor.email, finishedAt: new Date() } : { stopRequestedBy: actor.email },
  });
  await audit(actor, "walmart_comms.sku_cleanup.run_stopped", true, runId, { waiting: run.status === "WAITING_REPORT" });
  return { stopped: now };
}

async function assertIdle() {
  await failStalledCleanupRuns();
  if (await prisma.walmartCleanupRun.findFirst({ where: { status: ACTIVE }, select: { id: true } })) throw new Error("A SKU Clean Up run is already in progress.");
}

async function prepareScan(opts: ScanOptions) {
  const s = await getSetting("walmartSkuCleanup");
  walmartCreds(await getSetting("walmartComms"));
  await salsifyContext(opts.actor);
  await assertIdle();
  const run = await prisma.walmartCleanupRun.create({
    data: { mode: s.mode, trigger: opts.trigger, source: opts.upload ? "upload" : "report", fileName: opts.upload?.fileName.slice(0, 200) ?? null, status: opts.upload ? "RUNNING" : "WAITING_REPORT", phase: opts.upload ? "Starting" : "Asking Walmart for the Item report", startedById: opts.actor.id, startedBy: opts.actor.email },
  });
  await audit(opts.actor, "walmart_comms.sku_cleanup.scan_started", true, run.id, { mode: s.mode, source: run.source, fileName: run.fileName, trigger: opts.trigger });
  return { s, runId: run.id };
}

/** Starts a scan and returns its id; the rest (waiting for the report, retiring in Live) continues in the background. */
export async function startCleanupScan(opts: ScanOptions): Promise<string> {
  const { s, runId } = await prepareScan(opts);
  void executeScan(runId, s, opts).catch((err) => console.error("[sku-cleanup] scan", runId, errorMessage(err)));
  return runId;
}

/** Starts a scan and waits for it (tests). */
export async function runCleanupScan(opts: ScanOptions): Promise<string> {
  const { s, runId } = await prepareScan(opts);
  await executeScan(runId, s, opts);
  return runId;
}

type Counts = { active: number; checked: number; found: number; missing: number; pending: number };

async function executeScan(runId: string, s: WalmartSkuCleanupSettings, opts: ScanOptions, resumeRequestId: string | null = null) {
  const { actor } = opts;
  const wait = opts.wait ?? sleep;
  const counts: Counts = { active: 0, checked: 0, found: 0, missing: 0, pending: 0 };
  let phase = "Starting";
  let lastSave = 0;
  const save = async (progress: string | null = null, force = false) => {
    if (!force && Date.now() - lastSave < PROGRESS_EVERY_MS) return;
    lastSave = Date.now();
    const row = await prisma.walmartCleanupRun.update({ where: { id: runId }, data: { ...counts, phase, progress }, select: { stopRequestedBy: true } });
    if (row.stopRequestedBy) throw new RunStopped(`Stopped by ${row.stopRequestedBy}`);
  };
  const n = (x: number) => x.toLocaleString("en-US");
  try {
    const { orgId, key } = await salsifyContext(actor);
    let rows: ItemRow[];
    if (opts.upload) rows = opts.upload.rows;
    else {
      rows = await waitForItemReport(walmartCreds(await getSetting("walmartComms")), (await getSetting("walmartItemSync")).reportVersion, wait, resumeRequestId, async (data) => {
        const row = await prisma.walmartCleanupRun.update({ where: { id: runId }, data, select: { status: true } }).catch(() => null);
        if (!row || row.status !== "WAITING_REPORT") throw new ReportWaitEnded();
      });
      await prisma.walmartCleanupRun.update({ where: { id: runId }, data: { status: "RUNNING" } });
    }
    const active = activeRows(rows);
    counts.active = active.length;
    phase = "Checking Salsify";
    await save(null, true);

    const recent = new Set((await prisma.walmartCleanupItem.findMany({ where: { status: "RETIRED", retiredAt: { gt: new Date(Date.now() - PENDING_MS) } }, select: { sku: true } })).map((i) => i.sku.toLowerCase()));
    let done = 0;
    await pool(active, CONCURRENCY, async (r) => {
      const values = await retrying(() => readSalsifyValues(key, orgId, r.sku, s.property), wait);
      const base = { runId, sku: r.sku, title: r.itemName.slice(0, 300), publishStatus: r.publish };
      if (values === null) {
        counts.missing++;
        await prisma.walmartCleanupItem.create({ data: { ...base, status: "MISSING", detail: "Not in Salsify: left on Walmart" } });
      } else if (isDiscontinued(values, s.discontinuedValue)) {
        const pending = recent.has(r.sku.toLowerCase());
        if (pending) counts.pending++;
        else counts.found++;
        await prisma.walmartCleanupItem.create({ data: { ...base, salsifyStatus: values.join(", ").slice(0, 200), status: pending ? "PENDING" : "FOUND", detail: pending ? "Retired in the last 7 days; Walmart takes up to 48 hours" : null } });
      } else counts.checked++;
      done++;
      await save(`${n(done)} of ${n(active.length)} active listings`);
    });
    counts.checked += counts.found + counts.pending;

    if (s.mode === "LIVE" && counts.found) {
      if (overLimit(counts.found, s.maxPerRun)) {
        const msg = overLimitMessage(counts.found, s.maxPerRun);
        await prisma.walmartCleanupRun.update({ where: { id: runId }, data: { ...counts, status: "FAILED", phase: null, progress: null, error: msg, finishedAt: new Date() } });
        await audit(actor, "walmart_comms.sku_cleanup.over_limit", false, runId, { ...counts, maxPerRun: s.maxPerRun });
        return;
      }
      await prisma.walmartCleanupRun.update({ where: { id: runId }, data: { ...counts } });
      await retireFound(runId, "all", actor, { orgId, key, s, wait });
      await audit(actor, "walmart_comms.sku_cleanup.scan_finished", true, runId, { mode: s.mode, ...counts });
      return;
    }
    await prisma.walmartCleanupRun.update({ where: { id: runId }, data: { ...counts, status: "DONE", phase: null, progress: null, finishedAt: new Date() } });
    await audit(actor, "walmart_comms.sku_cleanup.scan_finished", true, runId, { mode: s.mode, ...counts });
  } catch (err) {
    if (err instanceof ReportWaitEnded) return;
    const stopped = err instanceof RunStopped;
    const msg = errorMessage(err);
    const text = stopped ? `${msg} while ${phase.toLowerCase()}.` : msg;
    await prisma.walmartCleanupRun.update({ where: { id: runId }, data: { ...counts, status: "FAILED", phase: null, progress: null, error: text.slice(0, 2000), finishedAt: new Date() } });
    await audit(actor, stopped ? "walmart_comms.sku_cleanup.run_stopped" : "walmart_comms.sku_cleanup.scan_failed", false, runId, { error: text });
  } finally {
    await pruneRuns().catch(() => undefined);
  }
}

type RetireContext = { orgId: string; key: string; s: WalmartSkuCleanupSettings; wait: Wait };

/**
 * Retires a run's found SKUs (all, or the ones given), one at a time: Salsify is read again first, and a SKU no
 * longer Discontinued (or no longer in Salsify) is skipped. Marks the run working while it goes, and done after.
 */
async function retireFound(runId: string, which: string[] | "all", actor: Actor, ctx: RetireContext) {
  const { orgId, key, s, wait } = ctx;
  const creds = walmartCreds(await getSetting("walmartComms"));
  const items = await prisma.walmartCleanupItem.findMany({ where: { runId, status: "FOUND", ...(which === "all" ? {} : { sku: { in: which } }) }, orderBy: { sku: "asc" } });
  await prisma.walmartCleanupRun.update({ where: { id: runId }, data: { status: "RUNNING", phase: "Retiring on Walmart", progress: `0 of ${items.length}`, error: null, stopRequestedBy: null, finishedAt: null } });
  let retired = 0;
  let failed = 0;
  try {
    for (const [i, item] of items.entries()) {
      const run = await prisma.walmartCleanupRun.update({ where: { id: runId }, data: { progress: `${i} of ${items.length}` }, select: { stopRequestedBy: true } });
      if (run.stopRequestedBy) throw new RunStopped(`Stopped by ${run.stopRequestedBy}`);
      await prisma.walmartCleanupItem.update({ where: { id: item.id }, data: { status: "RETIRING" } });
      try {
        const values = await retrying(() => readSalsifyValues(key, orgId, item.sku, s.property), wait);
        if (!isDiscontinued(values, s.discontinuedValue)) {
          const detail = values === null ? "No longer in Salsify: not retired" : `Salsify status is now "${values.join(", ") || "blank"}": not retired`;
          await prisma.walmartCleanupItem.update({ where: { id: item.id }, data: { status: "SKIPPED", salsifyStatus: values?.join(", ").slice(0, 200) ?? null, detail } });
          continue;
        }
        const res = await walmartRequest<Record<string, unknown>>(creds, "DELETE", `/v3/items/${encodeURIComponent(item.sku)}`);
        const message = typeof res?.message === "string" ? res.message : "Submitted for retirement";
        retired++;
        await prisma.walmartCleanupItem.update({ where: { id: item.id }, data: { status: "RETIRED", detail: message.slice(0, 500), retiredAt: new Date(), retiredBy: actor.email } });
        await audit(actor, "walmart_comms.sku_cleanup.retired", true, runId, { sku: item.sku, title: item.title, walmart: message });
      } catch (err) {
        failed++;
        await prisma.walmartCleanupItem.update({ where: { id: item.id }, data: { status: "FAILED", detail: errorMessage(err).slice(0, 1000) } });
        await audit(actor, "walmart_comms.sku_cleanup.retire_failed", false, runId, { sku: item.sku, error: errorMessage(err) });
      }
      if (i < items.length - 1) await wait(RETIRE_GAP_MS);
    }
    await finishRetire(runId, null);
  } catch (err) {
    await prisma.walmartCleanupItem.updateMany({ where: { runId, status: "RETIRING" }, data: { status: "FOUND" } });
    await finishRetire(runId, err instanceof RunStopped ? `${errorMessage(err)} while retiring; the SKUs retired before then are listed.` : errorMessage(err));
    if (err instanceof RunStopped) await audit(actor, "walmart_comms.sku_cleanup.run_stopped", true, runId, { retired, failed });
  }
}

/** Recounts the run's results after retiring. */
async function finishRetire(runId: string, error: string | null) {
  const by = await prisma.walmartCleanupItem.groupBy({ by: ["status"], where: { runId }, _count: true });
  const c = (st: string) => by.find((b) => b.status === st)?._count ?? 0;
  await prisma.walmartCleanupRun.update({ where: { id: runId }, data: { retired: c("RETIRED"), failed: c("FAILED"), found: c("FOUND"), status: error ? "FAILED" : "DONE", error, phase: null, progress: null, finishedAt: new Date() } });
}

/** Retires found SKUs of a finished run (Review, or a Live run over its limit): in the background. */
export async function startRetire(runId: string, which: string[] | "all", actor: Actor, opts: { wait?: Wait; await?: boolean } = {}) {
  const run = await prisma.walmartCleanupRun.findUnique({ where: { id: runId } });
  if (!run) throw new Error("Run not found");
  if (run.status === "RUNNING" || run.status === "WAITING_REPORT") throw new Error("This run is still in progress.");
  const count = await prisma.walmartCleanupItem.count({ where: { runId, status: "FOUND", ...(which === "all" ? {} : { sku: { in: which } }) } });
  if (!count) throw new Error("None of these SKUs are waiting to be retired.");
  const s = await getSetting("walmartSkuCleanup");
  const { orgId, key } = await salsifyContext(actor);
  walmartCreds(await getSetting("walmartComms"));
  await assertIdle();
  await audit(actor, "walmart_comms.sku_cleanup.retire_started", true, runId, { count, skus: which === "all" ? "all" : which.slice(0, 100) });
  const job = retireFound(runId, which, actor, { orgId, key, s, wait: opts.wait ?? sleep });
  if (opts.await) await job;
  else void job.catch((err) => console.error("[sku-cleanup] retire", runId, errorMessage(err)));
  return { count };
}

async function pruneRuns() {
  const old = await prisma.walmartCleanupRun.findMany({ where: { status: { in: ["DONE", "FAILED"] }, items: { none: { status: "RETIRED" } } }, orderBy: { createdAt: "desc" }, skip: KEEP_RUNS, select: { id: true } });
  if (old.length) await prisma.walmartCleanupRun.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
}

/** Hourly: when the schedule is due, starts a scan (in its mode; in the background, the report can take a while). */
export async function runScheduledCleanup(now = new Date()) {
  const s = await getSetting("walmartSkuCleanup");
  if (!isDue(s.schedule, now)) return;
  await startCleanupScan({ actor: CLEANUP_SCHEDULE_ACTOR, trigger: "schedule" }).catch((err) => console.error("[sku-cleanup] scheduled scan", errorMessage(err)));
}
