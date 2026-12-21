import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { WALMART_COMMS_RUN, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { itemSyncRunSchema } from "@/lib/walmart-comms/item-sync/schemas";
import { startItemSyncRun } from "@/lib/walmart-comms/item-sync/runner";

/** Run now from Walmart's Item report (in the mode set in Settings). */
export async function POST(req: Request) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_RUN });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, itemSyncRunSchema);
  if (body instanceof NextResponse) return body;
  try {
    const runId = await startItemSyncRun({ actor: { id: actor.id, email: actor.email }, trigger: "manual", full: body.full });
    return NextResponse.json({ ok: true, runId });
  } catch (err) {
    return jsonError(errorMessage(err));
  }
}
