import type { Metadata } from "next";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { nextRun } from "@/lib/timezone";
import { failStalledListingRuns } from "@/lib/shopify-listings/runner";
import { LISTINGS_RUN_PERMISSION, LISTINGS_SETTINGS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { OverviewClient, type RunRow } from "./overview-client";

export const metadata: Metadata = { title: "Shopify Listing Manager" };
export const dynamic = "force-dynamic";

export default async function ShopifyListingsPage() {
  const user = await requireTool(LISTINGS_TOOL);
  await failStalledListingRuns();
  const [s, stores, runs] = await Promise.all([
    getSetting("shopifyListings"),
    prisma.listingStore.findMany({ orderBy: { name: "asc" } }),
    prisma.listingRun.findMany({ orderBy: { createdAt: "desc" }, take: 25, include: { store: { select: { name: true, mode: true } } } }),
  ]);
  const toRow = (r: (typeof runs)[number]): RunRow => ({
    id: r.id,
    storeId: r.storeId,
    store: r.store.name,
    storeLive: r.store.mode === "LIVE",
    status: r.status,
    mode: r.mode,
    trigger: r.trigger,
    startedBy: r.startedBy,
    scanned: r.scanned,
    published: r.published,
    deleted: r.deleted,
    held: r.held,
    excluded: r.excluded,
    failed: r.failed,
    drafted: r.drafted,
    error: r.error,
    phase: r.phase,
    progress: r.progress,
    stopRequested: !!r.stopRequestedBy,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
  });
  // each store's latest run, even when it's older than the 25 listed
  const latest = await Promise.all(stores.map((st) => prisma.listingRun.findFirst({ where: { storeId: st.id }, orderBy: { createdAt: "desc" }, include: { store: { select: { name: true, mode: true } } } })));
  const next = nextRun(s.schedule, new Date());
  return (
    <OverviewClient
      stores={stores.map((st, i) => ({ id: st.id, name: st.name, shopDomain: st.shopDomain, enabled: st.enabled, mode: st.mode, channels: st.channelNames, maxDeletesPerRun: st.maxDeletesPerRun, lastRun: latest[i] ? toRow(latest[i]!) : null }))}
      runs={runs.map(toRow)}
      schedule={{ enabled: s.schedule.enabled, next: next?.toISOString() ?? null }}
      canRun={user.can(LISTINGS_RUN_PERMISSION)}
      canSettings={user.can(LISTINGS_SETTINGS_PERMISSION)}
    />
  );
}
