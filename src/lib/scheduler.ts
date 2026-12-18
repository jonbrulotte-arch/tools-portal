import cron from "node-cron";
import { createBackup, pruneScheduled } from "@/lib/backup";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { errorMessage } from "@/lib/api";
import { runScheduledQuotes } from "@/lib/shipping/schedule";
import { runScheduledMangoImport } from "@/lib/shipping/mango-import";
import { runScheduledProductRates } from "@/lib/shipping/product-rates";
import { runScheduledInventoryImport } from "@/lib/shipping/mango-inventory";
import { runScheduledSalsifyPush } from "@/lib/shipping/salsify-push";
import { runScheduledAutoEmails } from "@/lib/auto-emails/runner";
import { runScheduledPackaging } from "@/lib/packaging/jobs";
import { runScheduledShopifyListings } from "@/lib/shopify-listings/runner";
import { runScheduledWalmartComms } from "@/lib/walmart-comms/runner";
import { runScheduledZoneRefresh } from "@/lib/shipping/usps-zones";
import { runScheduledProductIdSync } from "@/lib/shopify-listings/product-ids/runner";
import { runScheduledItemSync } from "@/lib/walmart-comms/item-sync/runner";
import { runScheduledCleanup } from "@/lib/walmart-comms/sku-cleanup/runner";
import { runScheduledSalsifyTranslations } from "@/lib/salsify-tasks/translations/runner";
import { zonedParts } from "@/lib/timezone";

// Runs every hour on the hour and checks the backup, quote-run, Mango-import and Products schedules in settings,
// so schedule changes apply without restarting the server.
const g = globalThis as unknown as { __portalScheduler?: boolean };

export function startScheduler() {
  if (g.__portalScheduler) return;
  g.__portalScheduler = true;
  cron.schedule("0 * * * *", async () => {
    // scheduled shipping quote runs go in the background (they can take an hour or more)
    void runScheduledQuotes().catch((err) => console.error("[scheduler] scheduled quotes:", errorMessage(err)));
    void runScheduledMangoImport().catch((err) => console.error("[scheduler] Mango import:", errorMessage(err)));
    void runScheduledProductRates().catch((err) => console.error("[scheduler] Products run:", errorMessage(err)));
    void runScheduledInventoryImport().catch((err) => console.error("[scheduler] Mango inventory:", errorMessage(err)));
    void runScheduledSalsifyPush().catch((err) => console.error("[scheduler] Salsify push:", errorMessage(err)));
    void runScheduledPackaging().catch((err) => console.error("[scheduler] Packaging Configurator:", errorMessage(err)));
    void runScheduledShopifyListings().catch((err) => console.error("[scheduler] Shopify Listing Manager:", errorMessage(err)));
    void runScheduledZoneRefresh().catch((err) => console.error("[scheduler] USPS zone chart refresh:", errorMessage(err)));
    void runScheduledProductIdSync().catch((err) => console.error("[scheduler] Product ID Sync:", errorMessage(err)));
    void runScheduledItemSync().catch((err) => console.error("[scheduler] Item ID Sync:", errorMessage(err)));
    void runScheduledCleanup().catch((err) => console.error("[scheduler] SKU Clean Up:", errorMessage(err)));
    void runScheduledSalsifyTranslations().catch((err) => console.error("[scheduler] Salsify translations:", errorMessage(err)));
    try {
      const s = await getSetting("backup");
      const now = zonedParts(new Date(), s.timezone);
      if (s.schedule === "off" || now.hour !== s.hour) return;
      if (s.schedule === "weekly" && now.weekday !== s.weekday) return;
      const result = await createBackup("scheduled", null);
      await pruneScheduled(s.retention);
      await logAudit({ action: "backup.scheduled", category: "BACKUP", actorEmail: "system", targetId: result.name, metadata: result, ip: null, userAgent: null });
    } catch (err) {
      await logAudit({ action: "backup.scheduled", category: "BACKUP", actorEmail: "system", success: false, metadata: { error: errorMessage(err) }, ip: null, userAgent: null });
    }
  });
  // Automated Emails: checked every 5 minutes, sent on the tool's own interval (default 15)
  cron.schedule("*/5 * * * *", () => {
    void runScheduledAutoEmails().catch((err) => console.error("[scheduler] auto-emails:", errorMessage(err)));
    // Walmart MP Comms Manager: on its own interval (default 15 minutes)
    void runScheduledWalmartComms().catch((err) => console.error("[scheduler] Walmart MP Comms Manager:", errorMessage(err)));
  });
  console.log("[scheduler] backup and quote-run scheduler started");
}
