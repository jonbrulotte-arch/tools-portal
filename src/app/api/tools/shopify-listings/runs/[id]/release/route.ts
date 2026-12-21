import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { LISTINGS_RUN_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { releaseHeld } from "@/lib/shopify-listings/runner";

/** Deletes the products a run held back because of the deletion cap (each is checked again first). */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_RUN_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    return NextResponse.json({ ok: true, ...(await releaseHeld(id, { id: actor.id, email: actor.email })) });
  } catch (err) {
    return jsonError(errorMessage(err));
  }
}
