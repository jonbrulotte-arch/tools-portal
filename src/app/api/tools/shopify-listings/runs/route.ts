import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { LISTINGS_RUN_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { runStartSchema } from "@/lib/shopify-listings/schemas";
import { startListingRun } from "@/lib/shopify-listings/runner";

/** Run now: one store, or every enabled store (each in the mode asked; Live only for stores set to Live). */
export async function POST(req: Request) {
  const actor = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_RUN_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, runStartSchema);
  if (body instanceof NextResponse) return body;
  const stores = body.storeId ? [{ id: body.storeId }] : await prisma.listingStore.findMany({ where: { enabled: true, ...(body.mode === "LIVE" ? { mode: "LIVE" as const } : {}) }, select: { id: true } });
  if (!stores.length) return jsonError(body.mode === "LIVE" ? "No store is turned on and set to Live." : "No store is turned on.");
  const started: string[] = [];
  const errors: string[] = [];
  for (const s of stores) {
    try {
      started.push(await startListingRun(s.id, { actor: { id: actor.id, email: actor.email }, trigger: "manual", mode: body.mode }));
    } catch (err) {
      errors.push(errorMessage(err));
    }
  }
  if (!started.length) return jsonError(errors.join(" "));
  return NextResponse.json({ ok: true, runIds: started, errors });
}
