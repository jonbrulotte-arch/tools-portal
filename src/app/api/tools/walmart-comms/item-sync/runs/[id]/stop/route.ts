import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { WALMART_COMMS_RUN, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { stopItemSyncRun } from "@/lib/walmart-comms/item-sync/runner";

/** Stops a run: one waiting for Walmart's report ends now; one working ends at its next check. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_RUN });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    return NextResponse.json({ ok: true, ...(await stopItemSyncRun(id, { id: actor.id, email: actor.email })) });
  } catch (err) {
    return jsonError(errorMessage(err));
  }
}
