import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { parseBody } from "@/lib/api";
import { getSetting, setSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { productIdSettingsSchema } from "@/lib/walmart-comms/product-ids/stores";

export async function PATCH(req: Request) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, productIdSettingsSchema);
  if (body instanceof NextResponse) return body;
  const before = await getSetting("productIdSync");
  const after = await setSetting("productIdSync", body);
  await logAudit({ action: "walmart_comms.product_ids.settings_updated", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, targetType: "Setting", targetId: "productIdSync", metadata: { before, after } });
  return NextResponse.json({ ok: true });
}
