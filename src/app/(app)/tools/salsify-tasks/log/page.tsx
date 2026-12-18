import type { Metadata } from "next";
import { requireTool } from "@/lib/rbac";
import { getSetting } from "@/lib/settings";
import { SALSIFY_TASKS_TOOL } from "@/lib/salsify-tasks/access";
import { LOG_RETENTION_DAYS } from "@/lib/salsify-tasks/translations/runner";
import { LogClient } from "./log-client";

export const metadata: Metadata = { title: "Salsify Task Manager log" };

export default async function SalsifyTasksLogPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireTool(SALSIFY_TASKS_TOOL);
  const sp = await searchParams;
  const s = await getSetting("salsifyTasks");
  const initial = { run: sp.run ?? "", property: sp.property ?? "", locale: sp.locale ?? "", reason: sp.reason ?? "", status: sp.status ?? "", from: sp.from ?? "", to: sp.to ?? "", q: sp.q ?? "" };
  return <LogClient initial={initial} properties={s.translations.properties} languages={s.translations.languages.map((l) => ({ locale: l.locale, name: l.name }))} orgId={s.salsify.orgId} retentionDays={LOG_RETENTION_DAYS} />;
}
