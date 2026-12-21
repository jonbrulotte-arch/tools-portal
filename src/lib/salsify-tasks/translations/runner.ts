import { prisma } from "@/lib/prisma";
import { getSetting, type SalsifyTasksSettings } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { errorMessage } from "@/lib/api";
import { isDue } from "@/lib/timezone";
import { getUserSecret } from "@/lib/user-credentials";
import { iterateSalsifyFilter, plainValue, readSalsifyRecord, updateSalsifyProperties, type SalsifyWriteValue } from "@/lib/salsify";
import { googleTranslator, type Translator } from "@/lib/salsify-tasks/google-translate";
import { buildPayload, planProduct, sourceCode, stateKey, translateValue, translationFilter, type LocaleValue, type PlanItem } from "@/lib/salsify-tasks/translations/plan";

// Translations: every Salsify product that isn't excluded (Discontinued) gets its English (source locale) values
// translated into each language its Translation Language lists (a blank one is given every language first, when
// the product has English), when the language has no value or the English changed since it was translated. One
// Salsify update per product, with each changed property's whole localized value (other locales kept). Every value
// written (or failed) is a SalsifyTranslationChange row.

export type Actor = { id: string | null; email: string };
export const TRANSLATIONS_TASK = "TRANSLATIONS";
export const TRANSLATIONS_SCHEDULE_ACTOR: Actor = { id: null, email: "translation schedule" };
/** A running run that hasn't made progress for this long has stopped responding. */
export const STALL_MS = 30 * 60 * 1000;
/** Progress is saved at most this often (each save also checks for Stop). */
const PROGRESS_EVERY_MS = 5000;
/** Translations (or Salsify updates) failing this many times in a row stop the run. */
export const MAX_FAILURES_IN_A_ROW = 5;
/** Log rows older than this are deleted at the end of a run. */
export const LOG_RETENTION_DAYS = 180;
const PAGE_SIZE = 50;

type Wait = (ms: number) => Promise<unknown>;
class RunStopped extends Error {}

function audit(actor: Actor, action: string, success: boolean, targetId: string | null, metadata: Record<string, unknown>) {
  return logAudit({ action, category: "TOOL", actorId: actor.id, actorEmail: actor.email, success, targetType: "SalsifyTaskRun", targetId, metadata, ip: null, userAgent: null });
}

/** The Salsify key a run uses: the person's own when they start it, else the user chosen in Settings. */
export async function resolveTasksKey(s: SalsifyTasksSettings, actor: Actor) {
  if (actor.id) {
    const own = await getUserSecret(actor.id, "salsify");
    if (own) return { key: own, owner: actor.email };
  }
  const keyUserId = s.salsify.keyUserId;
  if (!keyUserId) throw new Error(actor.id ? "Add your Salsify API key in My Profile, or choose whose key scheduled runs use in Settings → Salsify." : "No user is chosen for scheduled runs' Salsify key (Settings → Salsify).");
  const key = await getUserSecret(keyUserId, "salsify");
  if (!key) throw new Error("The user chosen for the Salsify key no longer has a saved key.");
  const owner = (await prisma.user.findUnique({ where: { id: keyUserId }, select: { email: true } }))?.email ?? "chosen user";
  return { key, owner };
}

/** Marks runs left running by a restart as failed (startup). */
export async function markInterruptedSalsifyTaskRuns() {
  await prisma.salsifyTaskRun.updateMany({ where: { status: "RUNNING" }, data: { status: "FAILED", error: "Interrupted (the server restarted). The next run carries on where it left off.", phase: null, finishedAt: new Date() } });
}

/** Marks running runs that haven't made progress for 30 minutes as failed, so they no longer block new runs. */
export async function failStalledSalsifyTaskRuns(now = new Date()) {
  const r = await prisma.salsifyTaskRun.updateMany({
    where: { status: "RUNNING", updatedAt: { lt: new Date(now.getTime() - STALL_MS) } },
    data: { status: "FAILED", error: "Stopped responding (no progress for 30 minutes)", phase: null, finishedAt: now },
  });
  return r.count;
}

/** Asks a running run to stop (it ends at its next check); one that has stopped responding is marked failed now. */
export async function stopSalsifyTaskRun(runId: string, actor: Actor) {
  const run = await prisma.salsifyTaskRun.findUnique({ where: { id: runId } });
  if (!run) throw new Error("Run not found");
  if (run.status !== "RUNNING") throw new Error("This run has already finished.");
  const stalled = run.updatedAt.getTime() < Date.now() - STALL_MS;
  await prisma.salsifyTaskRun.update({
    where: { id: runId },
    data: stalled ? { status: "FAILED", error: `Stopped by ${actor.email} (it had stopped responding)`, phase: null, stopRequestedBy: actor.email, finishedAt: new Date() } : { stopRequestedBy: actor.email },
  });
  await audit(actor, "salsify_tasks.run_stopped", true, runId, { task: run.task, stalled });
  return { stopped: stalled };
}

async function isBusy(task: string) {
  return !!(await prisma.salsifyTaskRun.findFirst({ where: { task, status: "RUNNING", updatedAt: { gt: new Date(Date.now() - STALL_MS) } }, select: { id: true } }));
}

export type RunOptions = {
  actor: Actor;
  trigger: "schedule" | "manual";
  /** For tests: a stand-in for Google Translate, and for waiting between retries. */
  translator?: Translator;
  wait?: Wait;
};

async function createRun(opts: RunOptions) {
  await failStalledSalsifyTaskRuns();
  if (await isBusy(TRANSLATIONS_TASK)) throw new Error("A translation run is already in progress.");
  const run = await prisma.salsifyTaskRun.create({ data: { task: TRANSLATIONS_TASK, trigger: opts.trigger, startedById: opts.actor.id, startedBy: opts.actor.email } });
  await audit(opts.actor, "salsify_tasks.translations.run_started", true, run.id, { trigger: opts.trigger });
  return run.id;
}

/** Starts a run and returns its id; the work continues in the background. */
export async function startTranslationRun(opts: RunOptions): Promise<string> {
  const runId = await createRun(opts);
  void executeRun(runId, opts).catch((err) => console.error("[salsify-tasks] run", runId, errorMessage(err)));
  return runId;
}

/** Starts a run and waits for it (the schedule, and tests). */
export async function runTranslations(opts: RunOptions): Promise<string> {
  const runId = await createRun(opts);
  await executeRun(runId, opts);
  return runId;
}

type Counts = { scanned: number; productsUpdated: number; translated: number; baselined: number; skipped: number; failed: number; languagesAdded: number };
type Written = { item: PlanItem; value: LocaleValue };

/** Translates one plan item's English value into its language. */
const translateItem = (translator: Translator, item: PlanItem) => translateValue(item.source, (text) => translator.translate(text, item.language.google));

async function executeRun(runId: string, opts: RunOptions) {
  const { actor } = opts;
  const counts: Counts = { scanned: 0, productsUpdated: 0, translated: 0, baselined: 0, skipped: 0, failed: 0, languagesAdded: 0 };
  const notes: string[] = [];
  let phase = "Starting";
  let lastSave = 0;
  const save = async (progress: string | null = null, force = false) => {
    if (!force && Date.now() - lastSave < PROGRESS_EVERY_MS) return;
    lastSave = Date.now();
    const row = await prisma.salsifyTaskRun.update({ where: { id: runId }, data: { ...counts, phase, progress }, select: { stopRequestedBy: true } });
    if (row.stopRequestedBy) throw new RunStopped(`Stopped by ${row.stopRequestedBy}`);
  };
  const n = (x: number) => x.toLocaleString("en-US");
  try {
    const s = await getSetting("salsifyTasks");
    const { orgId } = s.salsify;
    if (!orgId) throw new Error("The Salsify organization ID isn't set (Settings → Salsify).");
    const { key } = await resolveTasksKey(s, actor);
    const translator = opts.translator ?? googleTranslator({ source: sourceCode(s) });
    const { properties, sourceLocale, languages } = s.translations;
    const { languageProperty } = s.salsify;
    const unknown = new Map<string, number>();
    let translateFailures = 0;
    let writeFailures = 0;
    let total: number | null = null;

    phase = "Reading Salsify";
    await save(null, true);
    for await (const page of iterateSalsifyFilter(key, orgId, translationFilter(s), { wait: opts.wait, pageSize: PAGE_SIZE })) {
      total ??= page.total;
      phase = "Translating";
      const ids = page.records.map((r) => r.id);
      const states = new Map((await prisma.salsifyTranslationState.findMany({ where: { productId: { in: ids } } })).map((st) => [`${st.productId}\u0000${stateKey(st.property, st.locale)}`, st.sourceHash]));
      for (const { id, record } of page.records) {
        counts.scanned++;
        const own = new Map<string, string>();
        for (const [k, v] of states) if (k.startsWith(`${id}\u0000`)) own.set(k.slice(id.length + 1), v);
        const plan = planProduct(record, { properties, sourceLocale, languages, languageProperty: s.salsify.languageProperty, states: own });
        for (const u of plan.unknownLanguages) unknown.set(u, (unknown.get(u) ?? 0) + 1);

        // existing translations seen for the first time: kept, and remembered as matching today's English
        for (const b of plan.items.filter((i) => i.action === "baseline")) {
          await prisma.salsifyTranslationState.upsert({
            where: { productId_property_locale: { productId: id, property: b.property, locale: b.language.locale } },
            update: { sourceHash: b.sourceHash },
            create: { productId: id, property: b.property, locale: b.language.locale, sourceHash: b.sourceHash },
          });
          counts.baselined++;
        }

        const todo = plan.items.filter((i) => i.action === "translate");
        if (!todo.length && !plan.languagesAdded) {
          counts.skipped++;
          await save(`${n(counts.scanned)}${total != null ? ` of ${n(total)}` : ""} products`);
          continue;
        }

        const written: Written[] = [];
        for (const item of todo) {
          try {
            const value = await translateItem(translator, item);
            if (Array.isArray(value) ? value.every((x) => !x.trim()) : !value.trim()) throw new Error("Google Translate returned an empty translation");
            written.push({ item, value });
            translateFailures = 0;
          } catch (err) {
            counts.failed++;
            translateFailures++;
            await prisma.salsifyTranslationChange.create({
              data: { runId, productId: id, property: item.property, locale: item.language.locale, reason: item.reason!, source: item.source, before: item.before ?? undefined, status: "FAILED", error: `Translation: ${errorMessage(err)}`.slice(0, 1000) },
            });
            if (translateFailures >= MAX_FAILURES_IN_A_ROW) throw new Error(`Google Translate failed ${MAX_FAILURES_IN_A_ROW} times in a row (${errorMessage(err)}). The run stopped so nothing is skipped; the next run carries on.`);
          }
        }

        // a blank language property gets every language, in the same update as the translations (not when every
        // translation failed: it stays blank and the next run tries again)
        const setLanguages = plan.languagesAdded && (!todo.length || written.length > 0);
        const languageRow = (status: "DONE" | "FAILED", error?: string) => ({ runId, productId: id, property: languageProperty, locale: "", reason: "LANGUAGES_SET" as const, source: plan.languageNames, after: plan.languageNames, status, ...(error ? { error } : {}) });
        if (written.length || setLanguages) {
          const payload: Record<string, SalsifyWriteValue> = buildPayload(
            plan.values,
            written.map((w) => ({ property: w.item.property, locale: w.item.language.locale, value: w.value })),
          );
          if (setLanguages) payload[languageProperty] = plan.languageNames;
          try {
            await updateSalsifyProperties(key, orgId, id, payload, opts.wait);
            writeFailures = 0;
            counts.productsUpdated++;
            counts.translated += written.length;
            if (setLanguages) counts.languagesAdded++;
            await prisma.salsifyTranslationChange.createMany({
              data: [
                ...(setLanguages ? [languageRow("DONE")] : []),
                ...written.map((w) => ({ runId, productId: id, property: w.item.property, locale: w.item.language.locale, reason: w.item.reason!, source: w.item.source, before: w.item.before ?? undefined, after: w.value, status: "DONE" as const })),
              ],
            });
            for (const w of written) {
              await prisma.salsifyTranslationState.upsert({
                where: { productId_property_locale: { productId: id, property: w.item.property, locale: w.item.language.locale } },
                update: { sourceHash: w.item.sourceHash },
                create: { productId: id, property: w.item.property, locale: w.item.language.locale, sourceHash: w.item.sourceHash },
              });
            }
            await audit(actor, "salsify_tasks.translations.product_updated", true, runId, { productId: id, values: written.map((w) => `${w.item.property} (${w.item.language.locale})`), ...(setLanguages ? { languagesAdded: plan.languageNames } : {}) });
          } catch (err) {
            // nothing remembered, so the next run tries again
            counts.failed += written.length;
            writeFailures++;
            const msg = `Salsify update: ${errorMessage(err)}`.slice(0, 1000);
            if (setLanguages) counts.failed++;
            await prisma.salsifyTranslationChange.createMany({
              data: [
                ...(setLanguages ? [languageRow("FAILED", msg)] : []),
                ...written.map((w) => ({ runId, productId: id, property: w.item.property, locale: w.item.language.locale, reason: w.item.reason!, source: w.item.source, before: w.item.before ?? undefined, after: w.value, status: "FAILED" as const, error: msg })),
              ],
            });
            await audit(actor, "salsify_tasks.translations.product_updated", false, runId, { productId: id, error: errorMessage(err) });
            if (writeFailures >= MAX_FAILURES_IN_A_ROW) throw new Error(`Salsify updates failed ${MAX_FAILURES_IN_A_ROW} times in a row (${errorMessage(err)}). The run stopped; the next run tries again.`);
          }
        }
        await save(`${n(counts.scanned)}${total != null ? ` of ${n(total)}` : ""} products`);
      }
    }

    if (unknown.size) {
      const list = [...unknown.entries()].map(([w, c]) => `"${w}" (${n(c)} product${c === 1 ? "" : "s"})`).join(", ");
      notes.push(`Translation Language values that match no language in Settings were ignored: ${list}.`);
    }
    await prisma.salsifyTranslationChange.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - LOG_RETENTION_DAYS * 86_400_000) } } });
    await prisma.salsifyTaskRun.update({ where: { id: runId }, data: { ...counts, status: "DONE", phase: null, progress: null, error: notes.join(" ") || null, finishedAt: new Date() } });
    await audit(actor, "salsify_tasks.translations.run_finished", true, runId, { ...counts, notes });
  } catch (err) {
    const msg = errorMessage(err);
    const stopped = err instanceof RunStopped;
    const text = stopped ? `${msg} while ${phase.toLowerCase()}. Values written before then are in the log.` : msg;
    await prisma.salsifyTaskRun.update({ where: { id: runId }, data: { ...counts, status: "FAILED", phase: null, progress: null, error: [text, ...notes].join(" ").slice(0, 2000), finishedAt: new Date() } });
    await audit(actor, stopped ? "salsify_tasks.run_stopped" : "salsify_tasks.translations.run_failed", false, runId, { ...counts, error: text });
  }
}

export type TestRow = {
  property: string;
  locale: string;
  language: string;
  action: PlanItem["action"];
  reason: PlanItem["reason"];
  source: LocaleValue;
  before: LocaleValue | null;
  /** What it would become (translated values only). */
  after: LocaleValue | null;
  error: string | null;
};

/**
 * Test translation for one product: what a run would do with it, and the translations it would write. Nothing is
 * written to Salsify or saved. With `all`, values that are up to date are translated too (to check the quality).
 */
export async function testTranslation(productId: string, actor: Actor, opts: { all?: boolean; translator?: Translator } = {}) {
  const s = await getSetting("salsifyTasks");
  const { orgId } = s.salsify;
  if (!orgId) throw new Error("The Salsify organization ID isn't set (Settings → Salsify).");
  const { key } = await resolveTasksKey(s, actor);
  const record = await readSalsifyRecord(key, orgId, productId);
  if (!record) throw new Error(`Product ${productId} isn't in Salsify.`);
  const status = plainValue(record[s.salsify.statusProperty]);
  const excluded = !!status && status.toLowerCase() === s.salsify.excludeValue.toLowerCase();
  const states = new Map((await prisma.salsifyTranslationState.findMany({ where: { productId } })).map((st) => [stateKey(st.property, st.locale), st.sourceHash]));
  const plan = planProduct(record, { properties: s.translations.properties, sourceLocale: s.translations.sourceLocale, languages: s.translations.languages, languageProperty: s.salsify.languageProperty, states });
  const translator = opts.translator ?? googleTranslator({ source: sourceCode(s) });
  const rows: TestRow[] = [];
  for (const item of plan.items) {
    let after: LocaleValue | null = null;
    let error: string | null = null;
    if (item.action === "translate" || opts.all) {
      try {
        after = await translateItem(translator, item);
      } catch (err) {
        error = errorMessage(err);
      }
    }
    rows.push({ property: item.property, locale: item.language.locale, language: item.language.name, action: item.action, reason: item.reason, source: item.source, before: item.before, after, error });
  }
  await audit(actor, "salsify_tasks.translations.tested", true, null, { productId, translated: rows.filter((r) => r.after != null).length, all: !!opts.all });
  return {
    productId,
    excluded,
    status,
    languageValue: plainValue(record[s.salsify.languageProperty]) == null ? null : record[s.salsify.languageProperty],
    languages: plan.languages.map((l) => l.name),
    languagesAdded: plan.languagesAdded,
    unknownLanguages: plan.unknownLanguages,
    rows,
  };
}

/** Hourly: when the schedule is due, runs the translations (unless a run is going). */
export async function runScheduledSalsifyTranslations(now = new Date()) {
  const s = await getSetting("salsifyTasks");
  if (!isDue(s.translations.schedule, now)) return;
  await failStalledSalsifyTaskRuns(now);
  if (await isBusy(TRANSLATIONS_TASK)) return;
  await runTranslations({ actor: TRANSLATIONS_SCHEDULE_ACTOR, trigger: "schedule" }).catch((err) => console.error("[salsify-tasks] scheduled run", errorMessage(err)));
}
