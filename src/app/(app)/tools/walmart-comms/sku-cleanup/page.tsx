import type { Metadata } from "next";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { WALMART_COMMS_RUN, WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { CleanupClient, type ItemRow, type RunRow } from "./cleanup-client";
import { CleanupSettings } from "./cleanup-settings";

export const metadata: Metadata = { title: "SKU Clean Up" };

const STATUSES = ["FOUND", "RETIRING", "RETIRED", "FAILED", "SKIPPED", "PENDING", "MISSING"] as const;
type Status = (typeof STATUSES)[number];
const MAX_ITEMS = 1000;

export default async function SkuCleanupPage({ searchParams }: { searchParams: Promise<{ run?: string; status?: string }> }) {
  const user = await requireTool(WALMART_COMMS_TOOL);
  const canManage = user.can(WALMART_COMMS_SETTINGS);
  const sp = await searchParams;
  const [runs, settings, sync] = await Promise.all([prisma.walmartCleanupRun.findMany({ orderBy: { createdAt: "desc" }, take: 15 }), getSetting("walmartSkuCleanup"), getSetting("walmartItemSync")]);
  const runId = sp.run && runs.some((r) => r.id === sp.run) ? sp.run : (runs[0]?.id ?? null);
  // found SKUs first: they're the ones to act on
  const status = STATUSES.includes(sp.status as Status) ? (sp.status as Status) : null;
  const where = runId ? { runId, ...(status ? { status } : {}) } : null;
  const [items, itemCount, byStatus] = where
    ? await Promise.all([
        prisma.walmartCleanupItem.findMany({ where, orderBy: [{ status: "asc" }, { sku: "asc" }], take: MAX_ITEMS }),
        prisma.walmartCleanupItem.count({ where }),
        prisma.walmartCleanupItem.groupBy({ by: ["status"], where: { runId: runId! }, _count: true }),
      ])
    : [[], 0, []];

  const runRows: RunRow[] = runs.map((r) => ({
    id: r.id,
    status: r.status,
    mode: r.mode,
    source: r.source,
    fileName: r.fileName,
    trigger: r.trigger,
    startedBy: r.startedBy,
    createdAt: r.createdAt.toISOString(),
    phase: r.phase,
    progress: r.progress,
    error: r.error,
    counts: { active: r.active, checked: r.checked, found: r.found, retired: r.retired, failed: r.failed, missing: r.missing, pending: r.pending },
  }));
  const itemRows: ItemRow[] = items.map((i) => ({ id: i.id, sku: i.sku, title: i.title, publishStatus: i.publishStatus, salsifyStatus: i.salsifyStatus, status: i.status, detail: i.detail, retiredAt: i.retiredAt?.toISOString() ?? null, retiredBy: i.retiredBy }));

  return (
    <div className="space-y-6">
      <CleanupClient
        runs={runRows}
        runId={runId}
        status={status}
        items={itemRows}
        itemCount={itemCount}
        statusCounts={Object.fromEntries(byStatus.map((b) => [b.status, b._count]))}
        maxItems={MAX_ITEMS}
        canRun={user.can(WALMART_COMMS_RUN)}
        canRetire={canManage}
        mode={settings.mode}
        maxPerRun={settings.maxPerRun}
        property={settings.property}
        discontinuedValue={settings.discontinuedValue}
        configured={!!sync.orgId}
      />
      {canManage && <CleanupSettings initial={settings} salsifyOrg={sync.orgId} />}
    </div>
  );
}
