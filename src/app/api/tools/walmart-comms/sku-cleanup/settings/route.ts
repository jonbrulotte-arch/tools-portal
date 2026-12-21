import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { jsonError, parseBody } from "@/lib/api";
import { getSetting, setSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { cleanupSettingsSchema } from "@/lib/walmart-comms/sku-cleanup/schemas";

export async function PATCH(req: Request) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, cleanupSettingsSchema);
  if (body instanceof NextResponse) return body;
  const { confirmLive, ...next } = body;
  const before = await getSetting("walmartSkuCleanup");
  if (next.mode === "LIVE" && before.mode !== "LIVE" && !confirmLive) return jsonError("Confirm switching to Live: runs will then retire listings on Walmart by themselves.");
  const after = await setSetting("walmartSkuCleanup", next);
  await logAudit({ action: "walmart_comms.sku_cleanup.settings_updated", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, targetType: "Setting", targetId: "walmartSkuCleanup", metadata: { before, after } });
  if (next.mode !== before.mode) await logAudit({ action: next.mode === "LIVE" ? "walmart_comms.sku_cleanup.mode_live" : "walmart_comms.sku_cleanup.mode_review", category: "TOOL", actorId: actor.id, actorEmail: actor.email, targetType: "Setting", targetId: "walmartSkuCleanup" });
  return NextResponse.json({ ok: true });
}
