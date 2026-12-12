import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { LISTINGS_RUN_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { productIdRunSchema } from "@/lib/shopify-listings/product-ids/schemas";
import { startProductIdRun } from "@/lib/shopify-listings/product-ids/runner";

/** Sync now: one store, or every store with the sync on (Live only for stores whose sync is set to Live). */
export async function POST(req: Request) {
  const actor = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_RUN_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, productIdRunSchema);
  if (body instanceof NextResponse) return body;
  const stores = body.storeId ? [{ id: body.storeId }] : await prisma.listingStore.findMany({ where: { idSyncEnabled: true, idPrefix: { not: null }, ...(body.mode === "LIVE" ? { idSyncMode: "LIVE" as const } : {}) }, select: { id: true } });
  if (!stores.length) return jsonError(body.mode === "LIVE" ? "No store has Product ID Sync on and set to Live." : "No store has Product ID Sync on.");
  const started: string[] = [];
  const errors: string[] = [];
  for (const s of stores) {
    try {
      started.push(await startProductIdRun(s.id, { actor: { id: actor.id, email: actor.email }, trigger: "manual", mode: body.mode, full: body.full }));
    } catch (err) {
      errors.push(errorMessage(err));
    }
  }
  if (!started.length) return jsonError(errors.join(" "));
  return NextResponse.json({ ok: true, runIds: started, errors });
}
