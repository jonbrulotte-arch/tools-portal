import { Prisma, type ListingStore } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { errorMessage } from "@/lib/api";
import { isDue } from "@/lib/timezone";
import { classify, isDraft, normSku, type SalsifyStatuses, type ScannedProduct } from "@/lib/shopify-listings/classify";
import { connectionFor } from "@/lib/shopify-listings/stores";
import { adminProductUrl, notifyHeld, notifyZeroPrice } from "@/lib/shopify-listings/notify";
import { deleteProduct, draftProduct, fetchProduct, productSnapshot, publishProduct, scanProducts } from "@/lib/shopify-listings/shopify";
import { draftStatuses, hideInSalsify, hideTarget, resolveListingsKey, salsifyStatuses, type HideResult, type HideTarget } from "@/lib/shopify-listings/salsify";
import type { ShopifyListingsSettings } from "@/lib/settings";
import type { ZeroPriceProduct } from "@/lib/email-templates";

// One run per store: read every active and draft product, classify them, then move active products priced $0.00
// to Draft (logged as an error, and emailed), publish (Group 1) and delete (Group 2, capped) — or, in preview, only
// record what would happen. Every change is a ListingChange row and an audit entry.

export type Actor = { id: string | null; email: string };
export const LISTINGS_SCHEDULE_ACTOR: Actor = { id: null, email: "listing schedule" };
/** A running run that hasn't made progress for this long has stopped responding. */
export const STALL_MS = 30 * 60 * 1000;
/** Progress is saved at most this often (each save also checks for Stop). */
const PROGRESS_EVERY_MS = 5000;

class RunStopped extends Error {}

function audit(actor: Actor, action: string, success: boolean, targetId: string, metadata: Record<string, unknown>) {
  return logAudit({ action, category: "SHOPIFY", actorId: actor.id, actorEmail: actor.email, success, targetType: "ListingStore", targetId, metadata, ip: null, userAgent: null });
}

/** Marks runs left running by a restart as failed (startup). */
export async function markInterruptedListingRuns() {
  await prisma.listingRun.updateMany({ where: { status: "RUNNING" }, data: { status: "FAILED", error: "Interrupted (the server restarted)", phase: null, finishedAt: new Date() } });
}

/** Marks running runs that haven't made progress for 30 minutes as failed, so they no longer block new runs. */
export async function failStalledListingRuns(now = new Date()) {
  const r = await prisma.listingRun.updateMany({
    where: { status: "RUNNING", updatedAt: { lt: new Date(now.getTime() - STALL_MS) } },
    data: { status: "FAILED", error: "Stopped responding (no progress for 30 minutes)", phase: null, finishedAt: now },
  });
  return r.count;
}

/**
 * Asks a running run to stop; it ends at its next check (within seconds). A run that has stopped responding is
 * marked failed straight away.
 */
export async function stopListingRun(runId: string, actor: Actor) {
  const run = await prisma.listingRun.findUnique({ where: { id: runId }, include: { store: { select: { name: true } } } });
  if (!run) throw new Error("Run not found");
  if (run.status !== "RUNNING") throw new Error("This run has already finished.");
  const stalled = run.updatedAt.getTime() < Date.now() - STALL_MS;
  if (stalled) {
    await prisma.listingRun.update({ where: { id: runId }, data: { status: "FAILED", error: `Stopped by ${actor.email} (it had stopped responding)`, phase: null, stopRequestedBy: actor.email, finishedAt: new Date() } });
  } else {
    await prisma.listingRun.update({ where: { id: runId }, data: { stopRequestedBy: actor.email } });
  }
  await audit(actor, "shopify_listings.run_stopped", true, run.storeId, { runId, store: run.store.name, stalled });
  return { stopped: stalled };
}

/** Whether a store already has a run going (one that's still making progress). */
async function isBusy(storeId: string) {
  return !!(await prisma.listingRun.findFirst({ where: { storeId, status: "RUNNING", updatedAt: { gt: new Date(Date.now() - STALL_MS) } }, select: { id: true } }));
}

export type RunOptions = {
  actor: Actor;
  trigger: "schedule" | "manual";
  /** Preview forces a dry run even on a live store; live needs the store to be in Live mode. */
  mode?: "PREVIEW" | "LIVE";
};

/** Starts a run and returns its id; the work continues in the background. */
export async function startListingRun(storeId: string, opts: RunOptions): Promise<string> {
  const store = await prisma.listingStore.findUnique({ where: { id: storeId } });
  if (!store) throw new Error("Store not found");
  if (!store.enabled) throw new Error(`${store.name} is turned off (Settings → Stores).`);
  const mode = opts.mode ?? store.mode;
  if (mode === "LIVE" && store.mode !== "LIVE") throw new Error(`${store.name} is in preview. Switch it to Live in Settings → Stores first.`);
  await failStalledListingRuns();
  if (await isBusy(storeId)) throw new Error(`A run for ${store.name} is already in progress.`);
  const run = await prisma.listingRun.create({ data: { storeId, mode, trigger: opts.trigger, startedById: opts.actor.id, startedBy: opts.actor.email } });
  await audit(opts.actor, "shopify_listings.run_started", true, store.id, { runId: run.id, store: store.name, mode, trigger: opts.trigger });
  void executeRun(run.id, store, mode, opts.actor).catch((err) => console.error("[shopify-listings] run", run.id, errorMessage(err)));
  return run.id;
}

/** Starts a run and waits for it (scheduled runs go one store after another). */
export async function runListingStore(storeId: string, opts: RunOptions): Promise<string> {
  const store = await prisma.listingStore.findUnique({ where: { id: storeId } });
  if (!store) throw new Error("Store not found");
  const mode = opts.mode ?? store.mode;
  const run = await prisma.listingRun.create({ data: { storeId, mode, trigger: opts.trigger, startedById: opts.actor.id, startedBy: opts.actor.email } });
  await executeRun(run.id, store, mode, opts.actor);
  return run.id;
}

/**
 * How a run updates Salsify before deleting (null when that's turned off). The property is looked up once, on the
 * first delete; if that fails, every delete in the run fails with the reason.
 */
type Hider = { s: ShopifyListingsSettings; key: string; target: () => Promise<HideTarget> } | null;
function makeHider(s: ShopifyListingsSettings, key: string): Hider {
  if (!s.salsify.hideOnDelete) return null;
  let found: Promise<HideTarget> | null = null;
  return {
    s,
    key,
    target: () => {
      found ??= hideTarget(s, key);
      return found;
    },
  };
}
const hideText = (s: ShopifyListingsSettings) =>
  s.salsify.hideOnDelete ? `, and set ${s.salsify.hideProperty} to ${s.salsify.hideValue} in Salsify${s.salsify.parentIdProperty.trim() ? " (and the parent record, if every variant is discontinued)" : ""}` : "";

type Counts = { scanned: number; published: number; deleted: number; held: number; excluded: number; failed: number; drafted: number };

async function executeRun(runId: string, store: ListingStore, mode: "PREVIEW" | "LIVE", actor: Actor) {
  const conn = connectionFor(store);
  const startedAt = new Date();
  const counts: Counts = { scanned: 0, published: 0, deleted: 0, held: 0, excluded: 0, failed: 0, drafted: 0 };
  const notes: string[] = [];
  // Saves the counts and what the run is doing; at most every few seconds unless forced. Each save also checks
  // whether someone pressed Stop.
  let phase = "Starting";
  let lastSave = 0;
  const save = async (progress: string | null = null, force = false) => {
    if (!force && Date.now() - lastSave < PROGRESS_EVERY_MS) return;
    lastSave = Date.now();
    const row = await prisma.listingRun.update({ where: { id: runId }, data: { ...counts, phase, progress }, select: { stopRequestedBy: true } });
    if (row.stopRequestedBy) throw new RunStopped(`Stopped by ${row.stopRequestedBy}`);
  };
  const setPhase = (p: string, progress: string | null = null) => {
    phase = p;
    return save(progress, true);
  };
  const of = (i: number, total: number) => `${i.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`;
  try {
    const s = await getSetting("shopifyListings");
    const exclusions = new Set((await prisma.listingExclusion.findMany({ select: { sku: true } })).map((e) => normSku(e.sku)));

    // 1. read every active and draft product
    await setPhase("Reading Shopify products");
    const products: ScannedProduct[] = [];
    for await (const page of scanProducts(conn)) {
      products.push(...page);
      counts.scanned = products.length;
      await save(`${counts.scanned.toLocaleString("en-US")} so far`);
    }

    // 2. Inventory Status for the drafts that could be deleted (an error leaves every draft alone)
    let statuses: SalsifyStatuses = new Map();
    let salsifyKey: string | null = null;
    if (products.some(isDraft)) {
      await setPhase("Checking Salsify");
      try {
        const { key } = await resolveListingsKey(s, actor);
        salsifyKey = key;
        statuses = await draftStatuses(s, key, products, { onProgress: (done, total) => save(`${of(done, total)} draft products`, done === 0) });
      } catch (err) {
        if (err instanceof RunStopped) throw err;
        notes.push(`Salsify: ${errorMessage(err)}. No draft products were deleted.`);
        statuses = new Map();
      }
    }

    // 3. classify
    const toDraft: { p: ScannedProduct; zeroSkus: string[] }[] = [];
    const publish: ScannedProduct[] = [];
    const remove: ScannedProduct[] = [];
    const ACTION_OF = { draft: "DRAFT", publish: "PUBLISH", delete: "DELETE" } as const;
    const excludedRows: { p: ScannedProduct; action: "PUBLISH" | "DELETE" | "DRAFT" }[] = [];
    for (const p of products) {
      const c = classify(p, exclusions, statuses, s.salsify.discontinuedValue);
      if (!c.group) continue;
      if (c.excluded) excludedRows.push({ p, action: ACTION_OF[c.group] });
      else if (c.group === "draft") toDraft.push({ p, zeroSkus: c.zeroSkus });
      else (c.group === "publish" ? publish : remove).push(p);
    }
    counts.excluded = excludedRows.length;
    const base = (p: ScannedProduct) => ({ runId, storeId: store.id, productId: p.id, title: p.title, skus: p.skus.filter((x) => x.trim()), actorEmail: actor.email });
    if (excludedRows.length) {
      await prisma.listingChange.createMany({ data: excludedRows.map(({ p, action }) => ({ ...base(p), action, status: "SKIPPED_EXCLUDED" as const, detail: "A SKU is on the exclusion list" })) });
    }

    // 4. active products priced $0.00: move to Draft so they can't be sold for free (an error in the Log, and emailed)
    const zeroPriced: ZeroPriceProduct[] = [];
    const zeroText = (skus: string[]) => `$0.00 price on ${skus.join(", ")}`;
    if (toDraft.length) await setPhase(mode === "PREVIEW" ? "Recording planned changes" : "Moving $0.00 products to Draft");
    for (const [i, { p, zeroSkus }] of toDraft.entries()) {
      await save(of(i, toDraft.length));
      if (mode === "PREVIEW") {
        await prisma.listingChange.create({ data: { ...base(p), action: "DRAFT", status: "PREVIEW", detail: `Would move to Draft: ${zeroText(zeroSkus)}` } });
        continue;
      }
      try {
        await draftProduct(conn, p.id);
        counts.drafted++;
        zeroPriced.push({ title: p.title, zeroSkus, adminUrl: adminProductUrl(store.shopDomain, p.id) });
        await prisma.listingChange.create({ data: { ...base(p), action: "DRAFT", status: "ZERO_PRICE", detail: "Moved to Draft", error: `${zeroText(zeroSkus)}. Set the price, then make it Active again.` } });
        await audit(actor, "shopify_listings.zero_price_drafted", true, store.id, { runId, productId: p.id, title: p.title, skus: p.skus, zeroSkus });
      } catch (err) {
        counts.failed++;
        await prisma.listingChange.create({ data: { ...base(p), action: "DRAFT", status: "FAILED", detail: `Move to Draft (${zeroText(zeroSkus)})`, error: errorMessage(err).slice(0, 1000) } });
        await audit(actor, "shopify_listings.zero_price_drafted", false, store.id, { runId, productId: p.id, title: p.title, zeroSkus, error: errorMessage(err) });
      }
    }
    if (mode === "LIVE" && toDraft.length > counts.drafted) notes.push(`${toDraft.length - counts.drafted} product(s) priced $0.00 couldn't be moved to Draft and may still be on sale; see the log.`);

    // 5. Group 1: add to the store's channels
    if (publish.length && !store.channelIds.length) notes.push("No sales channels are chosen for this store (Settings → Stores), so no products were added to channels.");
    const channelText = store.channelNames.join(", ");
    const toPublish = store.channelIds.length ? publish : [];
    if (toPublish.length) await setPhase(mode === "PREVIEW" ? "Recording planned changes" : "Adding to channels");
    for (const [i, p] of toPublish.entries()) {
      await save(of(i, toPublish.length));
      if (mode === "PREVIEW") {
        await prisma.listingChange.create({ data: { ...base(p), action: "PUBLISH", status: "PREVIEW", detail: `Would add to ${channelText}` } });
        continue;
      }
      try {
        await publishProduct(conn, p.id, store.channelIds);
        counts.published++;
        await prisma.listingChange.create({ data: { ...base(p), action: "PUBLISH", status: "DONE", detail: `Added to ${channelText}` } });
        await audit(actor, "shopify_listings.published", true, store.id, { runId, productId: p.id, title: p.title, skus: p.skus, channels: store.channelNames });
      } catch (err) {
        counts.failed++;
        await prisma.listingChange.create({ data: { ...base(p), action: "PUBLISH", status: "FAILED", detail: `Add to ${channelText}`, error: errorMessage(err).slice(0, 1000) } });
        await audit(actor, "shopify_listings.published", false, store.id, { runId, productId: p.id, title: p.title, error: errorMessage(err) });
      }
    }

    // 6. Group 2: delete, up to the cap; the rest wait for a person to release them
    if (remove.length) await setPhase(mode === "PREVIEW" ? "Recording planned changes" : "Deleting");
    for (const [i, p] of remove.entries()) {
      await save(of(i, remove.length));
      if (i >= store.maxDeletesPerRun) {
        counts.held++;
        await prisma.listingChange.create({ data: { ...base(p), action: "DELETE", status: "HELD_CAP", detail: `Over this store's limit of ${store.maxDeletesPerRun} deletions per run` } });
        continue;
      }
      if (mode === "PREVIEW") {
        await prisma.listingChange.create({ data: { ...base(p), action: "DELETE", status: "PREVIEW", detail: `Would delete: draft, every SKU discontinued in Salsify${hideText(s)}` } });
        continue;
      }
      await deleteOne(conn, store, runId, p, actor, counts, base(p), salsifyKey ? makeHider(s, salsifyKey) : null);
    }

    // $0.00 products moved to Draft: someone has to set the price and make them Active again
    if (mode === "LIVE" && zeroPriced.length) {
      const note = await notifyZeroPrice(s, runId, store, startedAt, zeroPriced, actor);
      if (note) notes.push(note);
    }

    // over the deletion cap: tell someone, since held products wait for a person to release them
    if (mode === "LIVE" && counts.held > 0) {
      const note = await notifyHeld(s, runId, store, counts.deleted, actor);
      if (note) notes.push(note);
    }

    await prisma.listingRun.update({ where: { id: runId }, data: { ...counts, status: "DONE", phase: null, progress: null, error: notes.join(" ") || null, finishedAt: new Date() } });
    await audit(actor, "shopify_listings.run_finished", true, store.id, { runId, store: store.name, mode, ...counts, zeroPriceCandidates: toDraft.length, publishCandidates: publish.length, deleteCandidates: remove.length, notes });
  } catch (err) {
    const msg = errorMessage(err);
    const stopped = err instanceof RunStopped;
    const text = stopped ? `${msg} while ${phase.toLowerCase()}. Changes made before then are in the log.` : msg;
    await prisma.listingRun.update({ where: { id: runId }, data: { ...counts, status: "FAILED", phase: null, progress: null, error: [text, ...notes].join(" ").slice(0, 2000), finishedAt: new Date() } });
    await audit(actor, stopped ? "shopify_listings.run_stopped" : "shopify_listings.run_failed", false, store.id, { runId, store: store.name, mode, error: text });
  }
}

type Conn = ReturnType<typeof connectionFor>;
type Base = { runId: string | null; storeId: string; productId: string; title: string; skus: string[]; actorEmail: string };

/** Snapshot, then delete; a failed snapshot means no delete. Returns the change row's id. */
async function deleteOne(conn: Conn, store: ListingStore, runId: string | null, p: ScannedProduct, actor: Actor, counts: Counts, base: Base, hider: Hider, existingChangeId?: string) {
  const write = (data: { status: "DONE" | "FAILED"; detail: string; error?: string; snapshot?: Prisma.InputJsonValue }) =>
    existingChangeId ? prisma.listingChange.update({ where: { id: existingChangeId }, data: { ...data, actorEmail: actor.email } }) : prisma.listingChange.create({ data: { ...base, action: "DELETE", ...data } });
  let snapshot: (NonNullable<Awaited<ReturnType<typeof productSnapshot>>> & { salsify?: { property: string } & HideResult }) | null = null;
  let hidden = "";
  try {
    snapshot = await productSnapshot(conn, p.id);
    if (!snapshot) throw new Error("The product no longer exists");
    // Salsify first, so a deleted product isn't published again; if this fails the product stays in Shopify
    if (hider) {
      let target: HideTarget;
      try {
        target = await hider.target();
        const r = await hideInSalsify(hider.s, hider.key, target, p.skus);
        snapshot.salsify = { property: target.property, ...r };
        const n = Object.keys(r.previous).length;
        const hiddenParents = r.parents.filter((x) => x.status === "hidden").map((x) => x.id);
        hidden = `; ${target.label} in Salsify (${n} SKU${n === 1 ? "" : "s"}${hiddenParents.length ? ` and parent ${hiddenParents.join(", ")}` : ""})`;
        const notes = r.parents.flatMap((x) => (x.note ? [x.note] : []));
        if (notes.length) hidden += `. ${notes.join("; ")}`;
        await audit(actor, "shopify_listings.salsify_hidden", true, store.id, { runId, productId: p.id, title: p.title, property: target.property, value: target.value, previous: r.previous, parents: r.parents });
      } catch (err) {
        await audit(actor, "shopify_listings.salsify_hidden", false, store.id, { runId, productId: p.id, title: p.title, skus: p.skus, error: errorMessage(err) });
        throw new Error(`Not deleted: Salsify couldn't be updated (${errorMessage(err)})`);
      }
    }
    await deleteProduct(conn, p.id);
    counts.deleted++;
    await write({ status: "DONE", detail: `Deleted: draft, every SKU discontinued in Salsify${hidden}`, snapshot: snapshot as unknown as Prisma.InputJsonValue });
    await audit(actor, "shopify_listings.deleted", true, store.id, { runId, productId: p.id, title: p.title, skus: p.skus, handle: snapshot.handle });
  } catch (err) {
    counts.failed++;
    await write({ status: "FAILED", detail: "Delete", error: errorMessage(err).slice(0, 1000), ...(snapshot ? { snapshot: snapshot as unknown as Prisma.InputJsonValue } : {}) });
    await audit(actor, "shopify_listings.deleted", false, store.id, { runId, productId: p.id, title: p.title, error: errorMessage(err) });
  }
}

/**
 * Deletes the products a run held back because of the cap. Each is checked again first (still a draft, still
 * every SKU discontinued, not excluded); the store must be live.
 */
export async function releaseHeld(runId: string, actor: Actor) {
  const run = await prisma.listingRun.findUnique({ where: { id: runId }, include: { store: true } });
  if (!run) throw new Error("Run not found");
  if (run.store.mode !== "LIVE") throw new Error(`${run.store.name} is in preview. Switch it to Live in Settings → Stores first.`);
  const held = await prisma.listingChange.findMany({ where: { runId, status: "HELD_CAP" }, orderBy: { createdAt: "asc" } });
  if (!held.length) return { deleted: 0, failed: 0, skipped: 0 };
  const conn = connectionFor(run.store);
  const s = await getSetting("shopifyListings");
  const exclusions = new Set((await prisma.listingExclusion.findMany({ select: { sku: true } })).map((e) => normSku(e.sku)));
  const { key } = await resolveListingsKey(s, actor);
  const hider = makeHider(s, key);
  const counts: Counts = { scanned: 0, published: 0, deleted: 0, held: 0, excluded: 0, failed: 0, drafted: 0 };
  let skipped = 0;
  for (const h of held) {
    const p = await fetchProduct(conn, h.productId).catch(() => null);
    const statuses = p ? await salsifyStatuses(s, key, p.skus) : new Map();
    const c = p ? classify(p, exclusions, statuses, s.salsify.discontinuedValue) : null;
    if (!p || c?.group !== "delete" || c.excluded) {
      skipped++;
      const why = !p ? "The product no longer exists" : c?.excluded ? "A SKU is now on the exclusion list" : "It no longer qualifies (not a draft, or not every SKU discontinued)";
      await prisma.listingChange.update({ where: { id: h.id }, data: { status: "FAILED", error: `Not deleted when released: ${why}`, actorEmail: actor.email } });
      continue;
    }
    await deleteOne(conn, run.store, runId, p, actor, counts, { runId, storeId: run.storeId, productId: p.id, title: p.title, skus: p.skus, actorEmail: actor.email }, hider, h.id);
  }
  await prisma.listingRun.update({ where: { id: runId }, data: { deleted: { increment: counts.deleted }, failed: { increment: counts.failed + skipped }, held: 0 } });
  await audit(actor, "shopify_listings.held_released", true, run.storeId, { runId, deleted: counts.deleted, failed: counts.failed, skipped });
  return { deleted: counts.deleted, failed: counts.failed, skipped };
}

/** Hourly: when the schedule is due, runs every enabled store in turn (each in its own mode). */
export async function runScheduledShopifyListings(now = new Date()) {
  const s = await getSetting("shopifyListings");
  if (!isDue(s.schedule, now)) return;
  await failStalledListingRuns(now);
  const stores = await prisma.listingStore.findMany({ where: { enabled: true }, orderBy: { name: "asc" } });
  for (const store of stores) {
    if (await isBusy(store.id)) continue;
    await runListingStore(store.id, { actor: LISTINGS_SCHEDULE_ACTOR, trigger: "schedule" }).catch((err) => console.error("[shopify-listings] scheduled run", store.name, errorMessage(err)));
  }
}
