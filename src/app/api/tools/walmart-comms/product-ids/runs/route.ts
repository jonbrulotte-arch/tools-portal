import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { WALMART_COMMS_RUN, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { productIdRunSchema } from "@/lib/walmart-comms/product-ids/stores";
import { startProductIdRun } from "@/lib/walmart-comms/product-ids/runner";

/** Sync now: one store, or every enabled store (Live only for stores set to Live). */
export async function POST(req: Request) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_RUN });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, productIdRunSchema);
  if (body instanceof NextResponse) return body;
  const stores = body.storeId ? [{ id: body.storeId }] : await prisma.productIdStore.findMany({ where: { enabled: true, ...(body.mode === "LIVE" ? { mode: "LIVE" as const } : {}) }, select: { id: true } });
  if (!stores.length) return jsonError(body.mode === "LIVE" ? "No store is turned on and set to Live." : "No store is turned on.");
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
