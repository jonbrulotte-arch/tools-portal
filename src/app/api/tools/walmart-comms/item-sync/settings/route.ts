import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { jsonError, parseBody } from "@/lib/api";
import { getSetting, setSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { itemSyncSettingsSchema } from "@/lib/walmart-comms/item-sync/schemas";

export async function PATCH(req: Request) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, itemSyncSettingsSchema);
  if (body instanceof NextResponse) return body;
  const { confirmLive, ...next } = body;
  const before = await getSetting("walmartItemSync");
  const goingLive = next.mode === "LIVE" && before.mode !== "LIVE";
  if (goingLive && !confirmLive) return jsonError("Confirm switching to Live: runs will then write to Salsify.");
  if (goingLive && !next.orgId) return jsonError("Set the Salsify organization ID before switching to Live.");
  if (next.keyUserId && !(await prisma.user.findUnique({ where: { id: next.keyUserId }, select: { id: true } }))) return jsonError("That user no longer exists.");
  const renamed = (Object.keys(next.properties) as (keyof typeof next.properties)[]).some((k) => next.properties[k] !== before.properties[k]) || next.orgId !== before.orgId;
  const after = await setSetting("walmartItemSync", next);
  // values were confirmed against the old properties (or organization): check every product again next time
  if (renamed) await prisma.walmartItemSync.deleteMany({});
  await logAudit({ action: "walmart_comms.item_sync.settings_updated", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, targetType: "Setting", targetId: "walmartItemSync", metadata: { before, after, cacheCleared: renamed } });
  if (next.mode !== before.mode) await logAudit({ action: next.mode === "LIVE" ? "walmart_comms.item_sync.mode_live" : "walmart_comms.item_sync.mode_preview", category: "TOOL", actorId: actor.id, actorEmail: actor.email, targetType: "Setting", targetId: "walmartItemSync" });
  return NextResponse.json({ ok: true });
}
