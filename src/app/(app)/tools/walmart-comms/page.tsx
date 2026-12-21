import type { Metadata } from "next";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { WALMART_COMMS_RUN, WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { activeSources } from "@/lib/walmart-comms/runner";
import { recipientsFor } from "@/lib/walmart-comms/notify";
import { WALMART_EVENT_TYPES, WALMART_SOURCES } from "@/lib/walmart-comms/types";
import { OverviewClient } from "./overview-client";

export const metadata: Metadata = { title: "Walmart notifications" };

/** The Overview's counts (outside the component: it reads the clock). */
async function load() {
  const week = new Date(Date.now() - 7 * 86_400_000);
  return Promise.all([
    prisma.walmartEvent.groupBy({ by: ["type"], where: { createdAt: { gte: week } }, _count: { _all: true } }),
    prisma.walmartEvent.findMany({ distinct: ["type"], orderBy: [{ type: "asc" }, { occurredAt: "desc" }], select: { type: true, title: true, occurredAt: true } }),
    prisma.walmartCheck.findMany(),
    prisma.walmartEvent.count({ where: { notifiedAt: null, notifyError: null, delivery: { not: "off" } } }),
    prisma.walmartEvent.count({ where: { notifiedAt: null, notifyError: { not: null }, delivery: { not: "off" }, createdAt: { gte: week } } }),
  ]);
}

export default async function WalmartCommsPage() {
  const user = await requireTool(WALMART_COMMS_TOOL);
  const s = await getSetting("walmartComms");
  const [counts, latest, checks, pending, failed] = await load();
  const active = activeSources(s);
  const check = new Map(checks.map((c) => [c.source, c]));
  return (
    <OverviewClient
      canRun={user.can(WALMART_COMMS_RUN)}
      canManage={user.can(WALMART_COMMS_SETTINGS)}
      configured={!!s.api.encClientId && !!s.api.encClientSecret}
      scheduleOn={s.schedule.enabled}
      intervalMinutes={s.schedule.intervalMinutes}
      pending={pending}
      failed={failed}
      sources={[...WALMART_SOURCES, { key: "email" as const, label: "Sending emails" }].map((x) => {
        const c = check.get(x.key);
        return { key: x.key, label: x.label, active: x.key === "email" || active.has(x.key as never), lastCheckedAt: c?.lastCheckedAt?.toISOString() ?? null, lastSuccessAt: c?.lastSuccessAt?.toISOString() ?? null, lastError: c?.lastError ?? null };
      })}
      types={WALMART_EVENT_TYPES.map((t) => {
        const last = latest.find((l) => l.type === t.key);
        return { key: t.key, group: t.group, label: t.label, delivery: s.types[t.key].delivery, recipients: recipientsFor(s, t.key).length, week: counts.find((c) => c.type === t.key)?._count._all ?? 0, last: last ? { title: last.title, at: last.occurredAt.toISOString() } : null };
      })}
    />
  );
}
