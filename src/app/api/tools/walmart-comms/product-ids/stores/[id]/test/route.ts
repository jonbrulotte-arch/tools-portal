import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { productIdConnection } from "@/lib/walmart-comms/product-ids/stores";
import { testProductIdStore } from "@/lib/walmart-comms/product-ids/shopify";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const store = await prisma.productIdStore.findUnique({ where: { id } });
  if (!store) return jsonError("Store not found", 404);
  try {
    const result = await testProductIdStore(productIdConnection(store));
    const ok = !result.missingScopes.length && !result.error;
    await logAudit({ action: "walmart_comms.product_ids.store_tested", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, success: ok, targetType: "ProductIdStore", targetId: id, metadata: { name: store.name, missingScopes: result.missingScopes, error: result.error } });
    return NextResponse.json({ ok, ...result });
  } catch (err) {
    await logAudit({ action: "walmart_comms.product_ids.store_tested", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, success: false, targetType: "ProductIdStore", targetId: id, metadata: { name: store.name, error: errorMessage(err) } });
    return jsonError(errorMessage(err), 502);
  }
}
