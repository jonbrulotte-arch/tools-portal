import type { ListingStore, ProductIdChangeStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { errorMessage } from "@/lib/api";
import { isDue } from "@/lib/timezone";
import { getSalsifyProperty, plainValue, readSalsifyRecord, updateSalsifyProperties } from "@/lib/salsify";
import { connectionFor } from "@/lib/shopify-listings/stores";
import { resolveListingsKey } from "@/lib/shopify-listings/salsify";
import { scanProductIds } from "@/lib/shopify-listings/product-ids/shopify";
import { mergeStoreValue, numericId, sameValues, skuOwners, skuTarget, storeValue, type RecordKind, type ShopifyProduct } from "@/lib/shopify-listings/product-ids/plan";

// Product ID Sync, part of the Shopify Listing Manager and using its stores and Salsify settings. One run per store
// with an ID prefix and the sync on: read every Shopify product, work out each Salsify record's value for the store, and write the
// records whose value is new or changed (in preview, only record what would be written). A record whose value is
// the same as the last run's isn't read again unless the run checks every record.

export type Actor = { id: string | null; email: string };
export const PRODUCT_ID_SCHEDULE_ACTOR: Actor = { id: null, email: "Product ID Sync schedule" };
/** A running run that hasn't made progress for this long has stopped responding. */
export const STALL_MS = 30 * 60 * 1000;
const PROGRESS_EVERY_MS = 5000;
/** Salsify records read or written at once. */
const CONCURRENCY = 4;

type Wait = (ms: number) => Promise<unknown>;
const sleep: Wait = (ms) => new Promise((r) => setTimeout(r, ms));

class RunStopped extends Error {}

function audit(actor: Actor, action: string, success: boolean, targetId: string, metadata: Record<string, unknown>) {
  return logAudit({ action, category: "SHOPIFY", actorId: actor.id, actorEmail: actor.email, success, targetType: "ListingStore", targetId, metadata, ip: null, userAgent: null });
}

/** Marks runs left running by a restart as failed (startup). */
export async function markInterruptedProductIdRuns() {
  await prisma.productIdRun.updateMany({ where: { status: "RUNNING" }, data: { status: "FAILED", error: "Interrupted (the server restarted)", phase: null, finishedAt: new Date() } });
}

export async function failStalledProductIdRuns(now = new Date()) {
  await prisma.productIdRun.updateMany({ where: { status: "RUNNING", updatedAt: { lt: new Date(now.getTime() - STALL_MS) } }, data: { status: "FAILED", error: "Stopped responding (no progress for 30 minutes)", phase: null, finishedAt: now } });
}

/** Asks a running run to stop (it ends at its next check); one that has stopped responding is marked failed now. */
export async function stopProductIdRun(runId: string, actor: Actor) {
  const run = await prisma.productIdRun.findUnique({ where: { id: runId }, include: { store: { select: { name: true } } } });
  if (!run) throw new Error("Run not found");
  if (run.status !== "RUNNING") throw new Error("This run has already finished.");
  const stalled = run.updatedAt.getTime() < Date.now() - STALL_MS;
  await prisma.productIdRun.update({ where: { id: runId }, data: stalled ? { status: "FAILED", error: `Stopped by ${actor.email} (it had stopped responding)`, phase: null, stopRequestedBy: actor.email, finishedAt: new Date() } : { stopRequestedBy: actor.email } });
  await audit(actor, "shopify_listings.product_ids.run_stopped", true, run.storeId, { runId, store: run.store.name, stalled });
  return { stopped: stalled };
}

async function isBusy(storeId: string) {
  return !!(await prisma.productIdRun.findFirst({ where: { storeId, status: "RUNNING", updatedAt: { gt: new Date(Date.now() - STALL_MS) } }, select: { id: true } }));
}

export type RunOptions = { actor: Actor; trigger: "schedule" | "manual"; mode?: "PREVIEW" | "LIVE"; full?: boolean; wait?: Wait };

/** Starts a run and returns its id; the work continues in the background. */
export async function startProductIdRun(storeId: string, opts: RunOptions): Promise<string> {
  const { store, mode } = await prepare(storeId, opts);
  const run = await prisma.productIdRun.create({ data: { storeId, mode, trigger: opts.trigger, full: !!opts.full, startedById: opts.actor.id, startedBy: opts.actor.email } });
  await audit(opts.actor, "shopify_listings.product_ids.run_started", true, store.id, { runId: run.id, store: store.name, mode, full: !!opts.full, trigger: opts.trigger });
  void executeRun(run.id, store, mode, opts).catch((err) => console.error("[product-id-sync] run", run.id, errorMessage(err)));
  return run.id;
}

/** Starts a run and waits for it (scheduled runs go one store after another, and tests). */
export async function runProductIdStore(storeId: string, opts: RunOptions): Promise<string> {
  const { store, mode } = await prepare(storeId, opts);
  const run = await prisma.productIdRun.create({ data: { storeId, mode, trigger: opts.trigger, full: !!opts.full, startedById: opts.actor.id, startedBy: opts.actor.email } });
  await audit(opts.actor, "shopify_listings.product_ids.run_started", true, store.id, { runId: run.id, store: store.name, mode, full: !!opts.full, trigger: opts.trigger });
  await executeRun(run.id, store, mode, opts);
  return run.id;
}

async function prepare(storeId: string, opts: RunOptions) {
  const store = await prisma.listingStore.findUnique({ where: { id: storeId } });
  if (!store) throw new Error("Store not found");
  if (!store.idPrefix) throw new Error(`${store.name} has no ID prefix (Product ID Sync → Stores).`);
  if (!store.idSyncEnabled) throw new Error(`Product ID Sync is turned off for ${store.name}.`);
  const mode = opts.mode ?? store.idSyncMode;
  if (mode === "LIVE" && store.idSyncMode !== "LIVE") throw new Error(`Product ID Sync is in preview for ${store.name}. Switch it to Live first.`);
  await failStalledProductIdRuns();
  if (await isBusy(storeId)) throw new Error(`A sync for ${store.name} is already in progress.`);
  return { store: { ...store, idPrefix: store.idPrefix }, mode };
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

const valuesOf = (v: unknown): string[] => (v == null ? [] : (Array.isArray(v) ? v : [v]).map((x) => plainValue(x) ?? "").filter(Boolean));

type Counts = { products: number; records: number; written: number; unchanged: number; missing: number; conflicts: number; failed: number };
/** A Salsify record to bring up to date. `parentId` is known for a parent; for a SKU it's read from Salsify. */
type Job = { record: string; product: ShopifyProduct; variantId: string | null; kind?: RecordKind; owner?: Parameters<typeof skuTarget>[0] };

async function executeRun(runId: string, store: ListingStore & { idPrefix: string }, mode: "PREVIEW" | "LIVE", opts: RunOptions) {
  const { actor } = opts;
  const wait = opts.wait ?? sleep;
  const conn = connectionFor(store);
  const prefix = store.idPrefix;
  const counts: Counts = { products: 0, records: 0, written: 0, unchanged: 0, missing: 0, conflicts: 0, failed: 0 };
  let phase = "Starting";
  let lastSave = 0;
  const save = async (progress: string | null = null, force = false) => {
    if (!force && Date.now() - lastSave < PROGRESS_EVERY_MS) return;
    lastSave = Date.now();
    const row = await prisma.productIdRun.update({ where: { id: runId }, data: { ...counts, phase, progress }, select: { stopRequestedBy: true } });
    if (row.stopRequestedBy) throw new RunStopped(`Stopped by ${row.stopRequestedBy}`);
  };
  const setPhase = (p: string) => {
    phase = p;
    return save(null, true);
  };
  const n = (x: number) => x.toLocaleString("en-US");
  try {
    const { property } = await getSetting("productIdSync");
    const listings = await getSetting("shopifyListings");
    const { orgId } = listings.salsify;
    const parentProp = listings.salsify.parentIdProperty.trim();
    if (!orgId) throw new Error("The Salsify organization ID isn't set (Listing Manager → Settings → Salsify).");
    const { key } = await resolveListingsKey(listings, actor);
    const info = await getSalsifyProperty(key, orgId, property);
    if (!info) throw new Error(`Salsify has no property "${property}".`);
    if (info.multiValued === false) throw new Error(`The Salsify property "${property}" holds one value. Make it multi-valued in Salsify, so each store's ID fits next to the others.`);

    // 1. every Shopify product
    await setPhase("Reading Shopify products");
    const products: ShopifyProduct[] = [];
    for await (const page of scanProductIds(conn)) {
      products.push(...page);
      counts.products = products.length;
      await save(`${n(counts.products)} so far`);
    }

    const synced = new Map((await prisma.productIdSync.findMany({ where: { storeId: store.id } })).map((r) => [r.record.toLowerCase(), r]));
    const change = (job: Job, kind: RecordKind, status: ProductIdChangeStatus, data: { before?: string[]; after?: string | null; detail?: string | null }) =>
      prisma.productIdChange.create({ data: { runId, storeId: store.id, record: job.record, kind, productId: numericId(job.product.id), variantId: job.variantId ? numericId(job.variantId) : null, title: job.product.title.slice(0, 300), status, before: data.before ?? [], after: data.after ?? null, detail: data.detail ?? null } });
    const remember = (record: string, kind: RecordKind, value: string, parentId: string | null) =>
      prisma.productIdSync.upsert({ where: { storeId_record: { storeId: store.id, record } }, update: { kind, value, parentId, syncedAt: new Date() }, create: { storeId: store.id, record, kind, value, parentId } });

    // A SKU on two products: kept on the first
    const { owners, conflicts } = skuOwners(products);
    for (const c of conflicts) {
      counts.conflicts++;
      await change({ record: c.sku, product: c.product, variantId: c.variant.id }, "variant", "CONFLICT", { detail: `SKU also on Shopify product ${numericId(c.other.id)} (${c.other.title}); that one was used` });
    }

    /**
     * Brings one record up to date: reads it (unless the last run already gave it this value), merges the store's
     * value into the property, and writes it when it changed. Returns the record's Parent ID (SKUs) or undefined
     * when the record couldn't be read.
     */
    const syncRecord = async (job: Job): Promise<string | null | undefined> => {
      const cached = synced.get(job.record.toLowerCase());
      if (job.owner && cached && !opts.full) {
        const t = skuTarget(job.owner, cached.parentId, prefix);
        if (t.value === cached.value && t.kind === cached.kind) {
          counts.unchanged++;
          return cached.parentId;
        }
      }
      if (!job.owner && cached && !opts.full) {
        if (cached.value === storeValue(prefix, numericId(job.product.id))) {
          counts.unchanged++;
          return null;
        }
      }
      const rec = await retrying(() => readSalsifyRecord(key, orgId, job.record), wait);
      if (!rec) {
        counts.missing++;
        await change(job, job.kind ?? "standalone", "MISSING", { detail: "Not in Salsify" });
        return undefined;
      }
      const parentId = job.owner && parentProp ? (plainValue(rec[parentProp])?.trim() ?? null) : null;
      const t = job.owner ? skuTarget(job.owner, parentId, prefix) : { kind: "parent" as const, value: storeValue(prefix, numericId(job.product.id)) };
      const before = valuesOf(rec[property]);
      const after = mergeStoreValue(before, prefix, t.value);
      if (sameValues(before, after)) {
        counts.unchanged++;
        await remember(job.record, t.kind, t.value, parentId);
        return parentId;
      }
      if (mode === "PREVIEW") {
        await change({ ...job, variantId: t.kind === "variant" ? job.variantId : null }, t.kind, "PREVIEW", { before, after: t.value, detail: "Would write" });
        return parentId;
      }
      try {
        await updateSalsifyProperties(key, orgId, job.record, { [property]: after }, wait);
        counts.written++;
        await remember(job.record, t.kind, t.value, parentId);
        await change({ ...job, variantId: t.kind === "variant" ? job.variantId : null }, t.kind, "DONE", { before, after: t.value, detail: "Written" });
      } catch (err) {
        counts.failed++;
        await change(job, t.kind, "FAILED", { before, after: t.value, detail: errorMessage(err).slice(0, 1000) });
      }
      return parentId;
    };

    // 2. each SKU record; their Parent IDs give the parent records
    await setPhase(mode === "PREVIEW" ? "Checking Salsify" : "Updating Salsify");
    const parents = new Map<string, { product: ShopifyProduct; others: Set<string> }>();
    counts.records = owners.length;
    let done = 0;
    await pool(owners, CONCURRENCY, async (o) => {
      const parentId = await syncRecord({ record: o.sku, product: o.product, variantId: o.variant.id, owner: o });
      if (parentId) {
        const p = parents.get(parentId);
        if (!p) parents.set(parentId, { product: o.product, others: new Set() });
        else if (p.product.id !== o.product.id) p.others.add(o.product.id);
      }
      done++;
      await save(`${n(done)} of ${n(owners.length)} SKUs`);
    });

    // 3. parent records: the Shopify product ID; a family split over several Shopify products is reported, not written
    const family = [...parents.entries()];
    counts.records += family.length;
    done = 0;
    await pool(family, CONCURRENCY, async ([parentId, p]) => {
      const record = `${parentId}${listings.salsify.parentSuffix.trim()}`;
      if (p.others.size) {
        counts.conflicts++;
        const ids = [p.product.id, ...p.others].map(numericId);
        await change({ record, product: p.product, variantId: null }, "parent", "CONFLICT", { detail: `Variants of ${parentId} are on more than one Shopify product (${ids.join(", ")}); the parent record was left as it is` });
      } else {
        await syncRecord({ record, product: p.product, variantId: null, kind: "parent" });
      }
      done++;
      await save(`${n(done)} of ${n(family.length)} parent records`);
    });

    await prisma.productIdRun.update({ where: { id: runId }, data: { ...counts, status: "DONE", phase: null, progress: null, finishedAt: new Date() } });
    await audit(actor, "shopify_listings.product_ids.run_finished", true, store.id, { runId, store: store.name, mode, full: !!opts.full, ...counts });
  } catch (err) {
    const msg = errorMessage(err);
    const stopped = err instanceof RunStopped;
    const text = stopped ? `${msg} while ${phase.toLowerCase()}. Records written before then are in the log.` : msg;
    await prisma.productIdRun.update({ where: { id: runId }, data: { ...counts, status: "FAILED", phase: null, progress: null, error: text.slice(0, 2000), finishedAt: new Date() } });
    await audit(actor, stopped ? "shopify_listings.product_ids.run_stopped" : "shopify_listings.product_ids.run_failed", false, store.id, { runId, store: store.name, mode, error: text });
  }
}

/** Hourly: when the schedule is due, syncs every enabled store in turn (each in its own mode). */
export async function runScheduledProductIdSync(now = new Date()) {
  const s = await getSetting("productIdSync");
  if (!isDue(s.schedule, now)) return;
  await failStalledProductIdRuns(now);
  const stores = await prisma.listingStore.findMany({ where: { idSyncEnabled: true, idPrefix: { not: null } }, orderBy: { name: "asc" } });
  for (const store of stores) {
    if (await isBusy(store.id)) continue;
    await runProductIdStore(store.id, { actor: PRODUCT_ID_SCHEDULE_ACTOR, trigger: "schedule" }).catch((err) => console.error("[product-id-sync] scheduled run", store.name, errorMessage(err)));
  }
}
