import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { parseBody } from "@/lib/api";
import { getSetting, setSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { LISTINGS_SETTINGS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { productIdSettingsSchema } from "@/lib/shopify-listings/product-ids/schemas";

export async function PATCH(req: Request) {
  const actor = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_SETTINGS_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, productIdSettingsSchema);
  if (body instanceof NextResponse) return body;
  const before = await getSetting("productIdSync");
  const after = await setSetting("productIdSync", body);
  await logAudit({ action: "shopify_listings.product_ids.settings_updated", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, targetType: "Setting", targetId: "productIdSync", metadata: { before, after } });
  return NextResponse.json({ ok: true });
}
