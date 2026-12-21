import type { Metadata } from "next";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { getUserSecret } from "@/lib/user-credentials";
import { nextRun } from "@/lib/timezone";
import { SALSIFY_TASKS_RUN_PERMISSION, SALSIFY_TASKS_SETTINGS_PERMISSION, SALSIFY_TASKS_TOOL } from "@/lib/salsify-tasks/access";
import { TRANSLATIONS_TASK } from "@/lib/salsify-tasks/translations/runner";
import { TranslationsClient, type RunRow } from "./translations-client";

export const metadata: Metadata = { title: "Salsify Task Manager" };
export const dynamic = "force-dynamic";

export default async function SalsifyTranslationsPage() {
  const user = await requireTool(SALSIFY_TASKS_TOOL);
  const [s, runs, ownKey, tracked] = await Promise.all([
    getSetting("salsifyTasks"),
    prisma.salsifyTaskRun.findMany({ where: { task: TRANSLATIONS_TASK }, orderBy: { createdAt: "desc" }, take: 25 }),
    getUserSecret(user.id, "salsify"),
    prisma.salsifyTranslationState.groupBy({ by: ["productId"] }).then((r) => r.length),
  ]);
  const keyUser = s.salsify.keyUserId ? ((await prisma.user.findUnique({ where: { id: s.salsify.keyUserId }, select: { email: true } }))?.email ?? null) : null;
  const next = s.translations.schedule.enabled ? nextRun(s.translations.schedule, new Date()) : null;
  const rows: RunRow[] = runs.map((r) => ({
    id: r.id,
    status: r.status,
    trigger: r.trigger,
    startedBy: r.startedBy,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    phase: r.phase,
    progress: r.progress,
    error: r.error,
    counts: { scanned: r.scanned, productsUpdated: r.productsUpdated, translated: r.translated, baselined: r.baselined, skipped: r.skipped, failed: r.failed, languagesAdded: r.languagesAdded },
  }));
  return (
    <TranslationsClient
      runs={rows}
      canRun={user.can(SALSIFY_TASKS_RUN_PERMISSION)}
      canManage={user.can(SALSIFY_TASKS_SETTINGS_PERMISSION)}
      hasOwnKey={!!ownKey}
      keyUser={keyUser}
      orgSet={!!s.salsify.orgId}
      nextRun={next?.toISOString() ?? null}
      scheduleOn={s.translations.schedule.enabled}
      properties={s.translations.properties}
      languages={s.translations.languages.map((l) => `${l.name} (${l.locale})`)}
      sourceLocale={s.translations.sourceLocale}
      languageProperty={s.salsify.languageProperty}
      statusProperty={s.salsify.statusProperty}
      excludeValue={s.salsify.excludeValue}
      tracked={tracked}
    />
  );
}
