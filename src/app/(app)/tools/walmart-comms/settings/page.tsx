import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireTool } from "@/lib/rbac";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { savedHint } from "@/lib/saved-hint";
import { isEmailConfigured } from "@/lib/graph-mail";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { WalmartSettingsClient } from "./settings-client";

export const metadata: Metadata = { title: "Walmart notification settings" };

export default async function WalmartSettingsPage() {
  const user = await requireTool(WALMART_COMMS_TOOL);
  if (!user.can(WALMART_COMMS_SETTINGS)) {
    await logAudit({ action: "access.denied", category: "AUTH", actorId: user.id, actorEmail: user.email, success: false, metadata: { page: "walmart-comms/settings", permission: WALMART_COMMS_SETTINGS } });
    redirect("/tools/walmart-comms");
  }
  const [s, platformEmail] = await Promise.all([getSetting("walmartComms"), isEmailConfigured()]);
  return (
    <WalmartSettingsClient
      userEmail={user.email}
      platformEmail={platformEmail}
      initial={{
        api: { clientId: savedHint(s.api.encClientId), hasSecret: !!s.api.encClientSecret },
        graph: { tenantId: savedHint(s.graph.encTenantId), clientId: savedHint(s.graph.encClientId), hasSecret: !!s.graph.encClientSecret, senderAddress: s.graph.senderAddress, senderName: s.graph.senderName },
        schedule: s.schedule,
        defaultTo: s.defaultTo,
        types: s.types,
        thresholds: s.thresholds,
        alerts: s.alerts,
        retentionDays: s.retentionDays,
      }}
    />
  );
}
