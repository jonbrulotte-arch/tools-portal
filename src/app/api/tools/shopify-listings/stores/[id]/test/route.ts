import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { LISTINGS_SETTINGS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { connectionFor } from "@/lib/shopify-listings/stores";
import { testListingStore } from "@/lib/shopify-listings/shopify";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_SETTINGS_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const store = await prisma.listingStore.findUnique({ where: { id } });
  if (!store) return jsonError("Store not found", 404);
  try {
    const result = await testListingStore(connectionFor(store));
    const ok = !result.missingScopes.length && !result.error;
    await logAudit({ action: "shopify_listings.store_tested", category: "SHOPIFY", actorId: actor.id, actorEmail: actor.email, success: ok, targetType: "ListingStore", targetId: id, metadata: { name: store.name, missingScopes: result.missingScopes, error: result.error } });
    return NextResponse.json({ ok, ...result });
  } catch (err) {
    await logAudit({ action: "shopify_listings.store_tested", category: "SHOPIFY", actorId: actor.id, actorEmail: actor.email, success: false, targetType: "ListingStore", targetId: id, metadata: { name: store.name, error: errorMessage(err) } });
    return jsonError(errorMessage(err), 502);
  }
}
