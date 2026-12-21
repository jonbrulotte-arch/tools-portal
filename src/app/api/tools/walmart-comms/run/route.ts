import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { runWalmartCheck } from "@/lib/walmart-comms/runner";
import { WALMART_COMMS_RUN, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";

// Check now: reads every source with a notification type on, stores new events and emails what's due.
export async function POST() {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_RUN });
  if (actor instanceof NextResponse) return actor;
  try {
    return NextResponse.json(await runWalmartCheck("MANUAL", { id: actor.id, email: actor.email }));
  } catch (err) {
    await logAudit({ action: "walmart_comms.checked", category: "TOOL", actorId: actor.id, actorEmail: actor.email, success: false, metadata: { trigger: "MANUAL", error: errorMessage(err) } });
    return jsonError(errorMessage(err), 409);
  }
}
