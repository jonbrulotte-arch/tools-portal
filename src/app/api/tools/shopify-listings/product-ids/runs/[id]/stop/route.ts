import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { LISTINGS_RUN_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { stopProductIdRun } from "@/lib/shopify-listings/product-ids/runner";

/** Stops a running sync: it ends at its next check; one that stopped responding is marked failed now. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_RUN_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    return NextResponse.json({ ok: true, ...(await stopProductIdRun(id, { id: actor.id, email: actor.email })) });
  } catch (err) {
    return jsonError(errorMessage(err));
  }
}
