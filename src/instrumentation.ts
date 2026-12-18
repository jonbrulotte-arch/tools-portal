export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.DISABLE_SCHEDULER !== "true") {
    const { startScheduler } = await import("@/lib/scheduler");
    startScheduler();
    const { syncToolRegistry } = await import("@/lib/tools/sync");
    await syncToolRegistry().catch((err) => console.error("[tools] registry sync failed", err));
    const { migrateAutoEmailCredentials } = await import("@/lib/settings");
    await migrateAutoEmailCredentials().catch((err) => console.error("[auto-emails] couldn't encrypt saved credentials", err));
    const { migrateUpsCredentials } = await import("@/lib/settings");
    await migrateUpsCredentials().catch((err) => console.error("[shipping] couldn't move the UPS credentials to their account", err));
    const { backfillApiUsageEstimates } = await import("@/lib/shipping/api-report");
    const { getSetting } = await import("@/lib/settings");
    await backfillApiUsageEstimates(await getSetting("shippingRates")).catch((err) => console.error("[shipping] couldn't estimate past API usage", err));
    const { failInterruptedJobs } = await import("@/lib/shipping/runner");
    await failInterruptedJobs().catch((err) => console.error("[shipping] couldn't mark interrupted jobs", err));
    const { markInterruptedPackagingJobs } = await import("@/lib/packaging/jobs");
    await markInterruptedPackagingJobs().catch((err) => console.error("[packaging] couldn't mark interrupted jobs", err));
    const { markInterruptedListingRuns } = await import("@/lib/shopify-listings/runner");
    await markInterruptedListingRuns().catch((err) => console.error("[shopify-listings] couldn't mark interrupted runs", err));
    const { markInterruptedProductIdRuns } = await import("@/lib/shopify-listings/product-ids/runner");
    await markInterruptedProductIdRuns().catch((err) => console.error("[product-id-sync] couldn't mark interrupted runs", err));
    const { markInterruptedSalsifyTaskRuns } = await import("@/lib/salsify-tasks/translations/runner");
    await markInterruptedSalsifyTaskRuns().catch((err) => console.error("[salsify-tasks] couldn't mark interrupted runs", err));
    const { recoverItemSyncRuns } = await import("@/lib/walmart-comms/item-sync/runner");
    await recoverItemSyncRuns().catch((err) => console.error("[item-id-sync] couldn't recover runs", err));
    const { recoverCleanupRuns } = await import("@/lib/walmart-comms/sku-cleanup/runner");
    await recoverCleanupRuns().catch((err) => console.error("[sku-cleanup] couldn't recover runs", err));
  }
}
