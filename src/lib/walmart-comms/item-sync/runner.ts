import type { WalmartItemChangeStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSetting, type WalmartItemSyncSettings } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { errorMessage } from "@/lib/api";
import { isDue } from "@/lib/timezone";
import { plainValue, readSalsifyRecord, updateSalsifyProperties } from "@/lib/salsify";
import { getUserSecret } from "@/lib/user-credentials";
import { walmartCreds, type WalmartCreds } from "@/lib/walmart-comms/client";
import { ReportWaitEnded, waitForItemReport } from "@/lib/walmart-comms/item-report";
import { diffValues, targetValues, valuesHash, VALUE_KEYS, type ItemRow, type ItemValues } from "@/lib/walmart-comms/item-sync/plan";

// Item ID Sync: Walmart's Item report → the four "WM.com MP …" properties in Salsify, matched by SKU = Salsify
// product ID. The report comes from Walmart (a recent one when there is one, else a new request, waited on) or from
// a file someone uploads. A SKU whose values are the same as when they were last confirmed in Salsify isn't read
// again unless the run checks every product. In preview, nothing is written: the changes are only listed.

export type Actor = { id: string | null; email: string };
export const ITEM_SYNC_SCHEDULE_ACTOR: Actor = { id: null, email: "Item ID Sync schedule" };
/** A run that hasn't made progress (or checked on its report) for this long has stopped responding. */
export const STALL_MS = 30 * 60 * 1000;
const PROGRESS_EVERY_MS = 5000;
const CONCURRENCY = 4;
/** Runs kept (with their changes); older ones are removed when a run finishes. */
const KEEP_RUNS = 20;

type Wait = (ms: number) => Promise<unknown>;
const sleep: Wait = (ms) => new Promise((r) => setTimeout(r, ms));

class RunStopped extends Error {}

export type Upload = { fileName: string; rows: ItemRow[] };
export type RunOptions = { actor: Actor; trigger: "schedule" | "manual"; full?: boolean; upload?: Upload; wait?: Wait };

function audit(actor: Actor, action: string, success: boolean, runId: string, metadata: Record<string, unknown>) {
  return logAudit({ action, category: "TOOL", actorId: actor.id, actorEmail: actor.email, success, targetType: "WalmartItemRun", targetId: runId, metadata, ...(actor.id ? {} : { ip: null, userAgent: null }) });
}

const ACTIVE = { in: ["WAITING_REPORT", "RUNNING"] as ("WAITING_REPORT" | "RUNNING")[] };

/**
 * The Salsify key a run uses (Item ID Sync and SKU Clean Up): the person's own when they start it, else the user
 * chosen in Item ID Sync's settings.
 */
export async function resolveWalmartSalsifyKey(s: Pick<WalmartItemSyncSettings, "keyUserId">, actor: Actor) {
  if (actor.id) {
    const own = await getUserSecret(actor.id, "salsify");
    if (own) return own;
  }
  if (!s.keyUserId) throw new Error(actor.id ? "Add your Salsify API key in My Profile, or choose whose key scheduled runs use (Item ID Sync → Settings)." : "No user is chosen for scheduled runs' Salsify key (Item ID Sync → Settings).");
  const key = await getUserSecret(s.keyUserId, "salsify");
  if (!key) throw new Error("The user chosen for the Salsify key no longer has a saved key.");
  return key;
}
export const resolveItemSyncKey = resolveWalmartSalsifyKey;

export async function failStalledItemSyncRuns(now = new Date()) {
  await prisma.walmartItemRun.updateMany({ where: { status: ACTIVE, updatedAt: { lt: new Date(now.getTime() - STALL_MS) } }, data: { status: "FAILED", error: "Stopped responding (no progress for 30 minutes)", phase: null, progress: null, finishedAt: now } });
}

/**
 * At startup: a run that was working on the report is marked failed; one waiting for Walmart's report carries on
 * waiting for the same report (in the background).
 */
export async function recoverItemSyncRuns() {
  await prisma.walmartItemRun.updateMany({ where: { OR: [{ status: "RUNNING" }, { status: "WAITING_REPORT", reportRequestId: null }] }, data: { status: "FAILED", error: "Interrupted (the server restarted)", phase: null, progress: null, finishedAt: new Date() } });
  const waiting = await prisma.walmartItemRun.findMany({ where: { status: "WAITING_REPORT" } });
  for (const run of waiting) {
    const actor = { id: run.startedById, email: run.startedBy ?? ITEM_SYNC_SCHEDULE_ACTOR.email };
    void getSetting("walmartItemSync")
      .then((s) => executeRun(run.id, s, { actor, trigger: run.trigger === "schedule" ? "schedule" : "manual", full: run.full }, run.reportRequestId))
      .catch((err) => console.error("[item-id-sync] resume", run.id, errorMessage(err)));
  }
}

/** Ends a run: one waiting for its report ends now; one working asks to stop at its next check. */
export async function stopItemSyncRun(runId: string, actor: Actor) {
  const run = await prisma.walmartItemRun.findUnique({ where: { id: runId } });
  if (!run) throw new Error("Run not found");
  if (run.status !== "RUNNING" && run.status !== "WAITING_REPORT") throw new Error("This run has already finished.");
  const now = !!(run.status === "WAITING_REPORT" || run.updatedAt.getTime() < Date.now() - STALL_MS);
  await prisma.walmartItemRun.update({
    where: { id: runId },
    data: now ? { status: "FAILED", error: `Stopped by ${actor.email}${run.status === "WAITING_REPORT" ? " while waiting for Walmart's report" : " (it had stopped responding)"}`, phase: null, progress: null, stopRequestedBy: actor.email, finishedAt: new Date() } : { stopRequestedBy: actor.email },
  });
  await audit(actor, "walmart_comms.item_sync.run_stopped", true, runId, { waiting: run.status === "WAITING_REPORT" });
  return { stopped: now };
}

async function prepare(opts: RunOptions) {
  const s = await getSetting("walmartItemSync");
  if (!s.orgId.trim()) throw new Error("The Salsify organization ID isn't set (Item ID Sync → Settings).");
  if (!opts.upload) walmartCreds(await getSetting("walmartComms"));
  // no Salsify key: say so now rather than after waiting for Walmart's report
  await resolveItemSyncKey(s, opts.actor);
  await failStalledItemSyncRuns();
  if (await prisma.walmartItemRun.findFirst({ where: { status: ACTIVE }, select: { id: true } })) throw new Error("An Item ID Sync is already in progress.");
  const run = await prisma.walmartItemRun.create({
    data: { mode: s.mode, trigger: opts.trigger, source: opts.upload ? "upload" : "report", fileName: opts.upload?.fileName.slice(0, 200) ?? null, full: !!opts.full, status: opts.upload ? "RUNNING" : "WAITING_REPORT", phase: opts.upload ? "Starting" : "Asking Walmart for the Item report", startedById: opts.actor.id, startedBy: opts.actor.email },
  });
  await audit(opts.actor, "walmart_comms.item_sync.run_started", true, run.id, { mode: s.mode, source: run.source, fileName: run.fileName, full: !!opts.full, trigger: opts.trigger });
  return { s, runId: run.id };
}

/** Starts a run and returns its id; the work (and the wait for Walmart's report) continues in the background. */
export async function startItemSyncRun(opts: RunOptions): Promise<string> {
  const { s, runId } = await prepare(opts);
  void executeRun(runId, s, opts).catch((err) => console.error("[item-id-sync] run", runId, errorMessage(err)));
  return runId;
}

/** Starts a run and waits for it (tests). */
export async function runItemSync(opts: RunOptions): Promise<string> {
  const { s, runId } = await prepare(opts);
  await executeRun(runId, s, opts);
  return runId;
}

/** Runs `fn` over `items`, at most `limit` at a time; stops at the first error. */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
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

/** Waits for Walmart's Item report through this run (shared with SKU Clean Up), then marks the run as working. */
async function reportRows(runId: string, creds: WalmartCreds, version: string, wait: Wait, requestId: string | null): Promise<ItemRow[]> {
  const rows = await waitForItemReport(creds, version, wait, requestId, async (data) => {
    const row = await prisma.walmartItemRun.update({ where: { id: runId }, data, select: { status: true } }).catch(() => null);
    if (!row || row.status !== "WAITING_REPORT") throw new ReportWaitEnded();
  });
  await prisma.walmartItemRun.update({ where: { id: runId }, data: { status: "RUNNING" } });
  return rows;
}

type Counts = { rows: number; changed: number; unchanged: number; missing: number; failed: number };

async function executeRun(runId: string, s: WalmartItemSyncSettings, opts: RunOptions, resumeRequestId: string | null = null) {
  const { actor } = opts;
  const wait = opts.wait ?? sleep;
  const mode = s.mode;
  const counts: Counts = { rows: 0, changed: 0, unchanged: 0, missing: 0, failed: 0 };
  let phase = "Starting";
  let lastSave = 0;
  const save = async (progress: string | null = null, force = false) => {
    if (!force && Date.now() - lastSave < PROGRESS_EVERY_MS) return;
    lastSave = Date.now();
    const row = await prisma.walmartItemRun.update({ where: { id: runId }, data: { ...counts, phase, progress }, select: { stopRequestedBy: true } });
    if (row.stopRequestedBy) throw new RunStopped(`Stopped by ${row.stopRequestedBy}`);
  };
  const n = (x: number) => x.toLocaleString("en-US");
  try {
    const orgId = s.orgId.trim();
    const key = await resolveItemSyncKey(s, actor);
    const rows = opts.upload ? opts.upload.rows : await reportRows(runId, walmartCreds(await getSetting("walmartComms")), s.reportVersion, wait, resumeRequestId);
    counts.rows = rows.length;
    phase = mode === "PREVIEW" ? "Checking Salsify" : "Updating Salsify";
    await save(null, true);

    const props = s.properties;
    const cache = new Map((await prisma.walmartItemSync.findMany()).map((c) => [c.sku.toLowerCase(), c.hash]));
    const remember = (sku: string, hash: string) => prisma.walmartItemSync.upsert({ where: { sku }, update: { hash }, create: { sku, hash } });
    const change = (r: ItemRow, status: WalmartItemChangeStatus, before: Partial<ItemValues>, after: Partial<ItemValues>, detail: string | null = null) =>
      prisma.walmartItemChange.create({ data: { runId, sku: r.sku, title: r.itemName.slice(0, 300), status, before, after, detail } });

    const todo: { row: ItemRow; target: ItemValues; hash: string }[] = [];
    for (const row of rows) {
      const target = targetValues(row);
      const hash = valuesHash(target);
      if (!opts.full && cache.get(row.sku.toLowerCase()) === hash) counts.unchanged++;
      else todo.push({ row, target, hash });
    }

    let done = 0;
    await pool(todo, CONCURRENCY, async ({ row, target, hash }) => {
      const rec = await retrying(() => readSalsifyRecord(key, orgId, row.sku), wait);
      if (!rec) {
        counts.missing++;
        await change(row, "MISSING", {}, target, "Not in Salsify");
      } else {
        const current = Object.fromEntries(VALUE_KEYS.map((k) => [k, plainValue(rec[props[k]])?.trim() ?? ""])) as ItemValues;
        const diff = diffValues(current, target);
        const keys = Object.keys(diff) as (keyof ItemValues)[];
        if (!keys.length) {
          counts.unchanged++;
          await remember(row.sku, hash);
        } else {
          const before = Object.fromEntries(keys.map((k) => [k, current[k]]));
          if (mode === "PREVIEW") {
            counts.changed++;
            await change(row, "PREVIEW", before, diff);
          } else {
            try {
              await updateSalsifyProperties(key, orgId, row.sku, Object.fromEntries(keys.map((k) => [props[k], diff[k]!])), wait);
              counts.changed++;
              await remember(row.sku, hash);
              await change(row, "DONE", before, diff);
            } catch (err) {
              counts.failed++;
              await change(row, "FAILED", before, diff, errorMessage(err).slice(0, 1000));
            }
          }
        }
      }
      done++;
      await save(`${n(done)} of ${n(todo.length)} products to check`);
    });

    await prisma.walmartItemRun.update({ where: { id: runId }, data: { ...counts, status: "DONE", phase: null, progress: null, finishedAt: new Date() } });
    await audit(actor, "walmart_comms.item_sync.run_finished", true, runId, { mode, ...counts });
  } catch (err) {
    if (err instanceof ReportWaitEnded) return;
    const msg = errorMessage(err);
    const stopped = err instanceof RunStopped;
    const text = stopped ? `${msg} while ${phase.toLowerCase()}. Products written before then are in the log.` : msg;
    await prisma.walmartItemRun.update({ where: { id: runId }, data: { ...counts, status: "FAILED", phase: null, progress: null, error: text.slice(0, 2000), finishedAt: new Date() } });
    await audit(actor, stopped ? "walmart_comms.item_sync.run_stopped" : "walmart_comms.item_sync.run_failed", false, runId, { mode, error: text });
  } finally {
    await pruneRuns().catch(() => undefined);
  }
}

async function pruneRuns() {
  const old = await prisma.walmartItemRun.findMany({ where: { status: { in: ["DONE", "FAILED"] } }, orderBy: { createdAt: "desc" }, skip: KEEP_RUNS, select: { id: true } });
  if (old.length) await prisma.walmartItemRun.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
}

/** Hourly: when the schedule is due, starts a run (in the background: the report can take a while). */
export async function runScheduledItemSync(now = new Date()) {
  const s = await getSetting("walmartItemSync");
  if (!isDue(s.schedule, now)) return;
  await startItemSyncRun({ actor: ITEM_SYNC_SCHEDULE_ACTOR, trigger: "schedule" }).catch((err) => console.error("[item-id-sync] scheduled run", errorMessage(err)));
}
