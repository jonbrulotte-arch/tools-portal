import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { jsonError, parseBody } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { getSetting, setSetting } from "@/lib/settings";
import { LISTINGS_SETTINGS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { listingsSettingsSchema } from "@/lib/shopify-listings/schemas";

export async function PATCH(req: Request) {
  const user = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_SETTINGS_PERMISSION });
  if (user instanceof NextResponse) return user;
  const body = await parseBody(req, listingsSettingsSchema);
  if (body instanceof NextResponse) return body;
  if (body.salsify.keyUserId) {
    const key = await prisma.userCredential.findUnique({ where: { userId_provider: { userId: body.salsify.keyUserId, provider: "salsify" } } });
    if (!key) return jsonError("The user chosen for scheduled runs has no saved Salsify key.");
  }
  const before = await getSetting("shopifyListings");
  await setSetting("shopifyListings", body);
  await logAudit({ action: "shopify_listings.settings_updated", category: "SETTINGS", actorId: user.id, actorEmail: user.email, targetType: "Setting", targetId: "shopifyListings", metadata: { before, after: body } });
  return NextResponse.json({ ok: true });
}
