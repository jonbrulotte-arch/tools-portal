import type { Metadata } from "next";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { getUserSecret } from "@/lib/user-credentials";
import { WALMART_COMMS_RUN, WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { ItemSyncClient, type ChangeRow, type RunRow } from "./item-sync-client";
import { ItemSyncSettings } from "./item-sync-settings";

export const metadata: Metadata = { title: "Item ID Sync" };

const STATUSES = ["PREVIEW", "DONE", "FAILED", "MISSING"] as const;
type Status = (typeof STATUSES)[number];
const MAX_CHANGES = 500;

export default async function ItemSyncPage({ searchParams }: { searchParams: Promise<{ run?: string; status?: string }> }) {
  const user = await requireTool(WALMART_COMMS_TOOL);
  const canManage = user.can(WALMART_COMMS_SETTINGS);
  const sp = await searchParams;
  const [runs, settings, ownKey, keyUsers] = await Promise.all([
    prisma.walmartItemRun.findMany({ orderBy: { createdAt: "desc" }, take: 15 }),
    getSetting("walmartItemSync"),
    getUserSecret(user.id, "salsify"),
    canManage ? prisma.userCredential.findMany({ where: { provider: "salsify", user: { status: "ACTIVE" } }, select: { user: { select: { id: true, name: true, email: true } } } }) : [],
  ]);
  const runId = sp.run && runs.some((r) => r.id === sp.run) ? sp.run : (runs[0]?.id ?? null);
  const status = STATUSES.includes(sp.status as Status) ? (sp.status as Status) : null;
  const where = runId ? { runId, ...(status ? { status } : {}) } : null;
  const [changes, changeCount, byStatus] = where
    ? await Promise.all([
        prisma.walmartItemChange.findMany({ where, orderBy: [{ status: "asc" }, { sku: "asc" }], take: MAX_CHANGES }),
        prisma.walmartItemChange.count({ where }),
        prisma.walmartItemChange.groupBy({ by: ["status"], where: { runId: runId! }, _count: true }),
      ])
    : [[], 0, []];

  const runRows: RunRow[] = runs.map((r) => ({
    id: r.id,
    status: r.status,
    mode: r.mode,
    source: r.source,
    fileName: r.fileName,
    full: r.full,
    trigger: r.trigger,
    startedBy: r.startedBy,
    createdAt: r.createdAt.toISOString(),
    phase: r.phase,
    progress: r.progress,
    error: r.error,
    counts: { rows: r.rows, changed: r.changed, unchanged: r.unchanged, missing: r.missing, failed: r.failed },
  }));
  const asValues = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, string>) : {});
  const changeRows: ChangeRow[] = changes.map((c) => ({ id: c.id, sku: c.sku, title: c.title, status: c.status, before: asValues(c.before), after: asValues(c.after), detail: c.detail }));

  return (
    <div className="space-y-6">
      <ItemSyncClient
        runs={runRows}
        runId={runId}
        status={status}
        changes={changeRows}
        changeCount={changeCount}
        statusCounts={Object.fromEntries(byStatus.map((b) => [b.status, b._count]))}
        maxChanges={MAX_CHANGES}
        canRun={user.can(WALMART_COMMS_RUN)}
        mode={settings.mode}
        properties={settings.properties}
        configured={!!settings.orgId}
        hasOwnKey={!!ownKey}
      />
      {canManage && <ItemSyncSettings initial={settings} keyUsers={keyUsers.map((k) => k.user)} />}
    </div>
  );
}
