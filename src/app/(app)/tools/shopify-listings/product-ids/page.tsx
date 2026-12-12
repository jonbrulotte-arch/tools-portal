import type { Metadata } from "next";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { getUserSecret } from "@/lib/user-credentials";
import { LISTINGS_RUN_PERMISSION, LISTINGS_SETTINGS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { ProductIdsClient, type ChangeRow, type RunRow } from "./product-ids-client";
import { ProductIdSettings } from "./product-ids-settings";

export const metadata: Metadata = { title: "Product ID Sync" };

const STATUSES = ["PREVIEW", "DONE", "FAILED", "MISSING", "CONFLICT"] as const;
type Status = (typeof STATUSES)[number];
const MAX_CHANGES = 500;

export default async function ProductIdSyncPage({ searchParams }: { searchParams: Promise<{ run?: string; status?: string }> }) {
  const user = await requireTool(LISTINGS_TOOL);
  const canManage = user.can(LISTINGS_SETTINGS_PERMISSION);
  const sp = await searchParams;
  const [stores, runs, settings, listings, ownKey] = await Promise.all([
    prisma.listingStore.findMany({ orderBy: { name: "asc" } }),
    prisma.productIdRun.findMany({ orderBy: { createdAt: "desc" }, take: 15, include: { store: { select: { name: true } } } }),
    getSetting("productIdSync"),
    getSetting("shopifyListings"),
    getUserSecret(user.id, "salsify"),
  ]);
  const runId = sp.run && runs.some((r) => r.id === sp.run) ? sp.run : (runs[0]?.id ?? null);
  const status = STATUSES.includes(sp.status as Status) ? (sp.status as Status) : null;
  const where = runId ? { runId, ...(status ? { status } : {}) } : null;
  const [changes, changeCount, byStatus] = where
    ? await Promise.all([
        prisma.productIdChange.findMany({ where, orderBy: [{ status: "asc" }, { record: "asc" }], take: MAX_CHANGES }),
        prisma.productIdChange.count({ where }),
        prisma.productIdChange.groupBy({ by: ["status"], where: { runId: runId! }, _count: true }),
      ])
    : [[], 0, []];

  const keyUserId = listings.salsify.keyUserId;
  const keyUserEmail = canManage && keyUserId ? ((await prisma.user.findUnique({ where: { id: keyUserId }, select: { email: true } }))?.email ?? "a former user") : null;

  const runRows: RunRow[] = runs.map((r) => ({
    id: r.id,
    store: r.store.name,
    status: r.status,
    mode: r.mode,
    full: r.full,
    trigger: r.trigger,
    startedBy: r.startedBy,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    phase: r.phase,
    progress: r.progress,
    error: r.error,
    counts: { products: r.products, records: r.records, written: r.written, unchanged: r.unchanged, missing: r.missing, conflicts: r.conflicts, failed: r.failed },
  }));
  const changeRows: ChangeRow[] = changes.map((c) => ({ id: c.id, record: c.record, kind: c.kind, productId: c.productId, variantId: c.variantId, title: c.title, before: c.before, after: c.after, status: c.status, detail: c.detail }));

  return (
    <div className="space-y-6">
      <ProductIdsClient
        stores={stores.filter((s) => s.idPrefix).map((s) => ({ id: s.id, name: s.name, mode: s.idSyncMode, enabled: s.idSyncEnabled, shopDomain: s.shopDomain }))}
        runs={runRows}
        runId={runId}
        status={status}
        changes={changeRows}
        changeCount={changeCount}
        statusCounts={Object.fromEntries(byStatus.map((b) => [b.status, b._count]))}
        maxChanges={MAX_CHANGES}
        canRun={user.can(LISTINGS_RUN_PERMISSION)}
        property={settings.property}
        hasOwnKey={!!ownKey}
      />
      {canManage && (
        <ProductIdSettings
          initial={settings}
          stores={stores.map((s) => ({ id: s.id, name: s.name, shopDomain: s.shopDomain, idPrefix: s.idPrefix, idSyncEnabled: s.idSyncEnabled, idSyncMode: s.idSyncMode }))}
          salsify={{ orgId: listings.salsify.orgId, keyUser: keyUserEmail, parentIdProperty: listings.salsify.parentIdProperty, parentSuffix: listings.salsify.parentSuffix }}
        />
      )}
    </div>
  );
}
