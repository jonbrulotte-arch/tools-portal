import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { walmartSampleSchema } from "@/lib/walmart-comms/schemas";
import { sampleEvent } from "@/lib/walmart-comms/samples";
import { sampleAlertPlan, sendSampleEmail, sendWalmartAlert } from "@/lib/walmart-comms/notify";
import { eventTypeLabel } from "@/lib/walmart-comms/types";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";

/** Sends an example email of one notification type (or the failure alert) to the addresses on the form. */
export async function POST(req: Request) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, walmartSampleSchema);
  if (body instanceof NextResponse) return body;
  const to = [...new Set(body.to)];
  const s = await getSetting("walmartComms");
  try {
    if (body.type === "ALERT") await sendWalmartAlert(s, to, sampleAlertPlan(), true);
    else await sendSampleEmail(s, to, sampleEvent(body.type), s.types[body.type].delivery === "digest");
    await logAudit({ action: "walmart_comms.sample_sent", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, metadata: { type: body.type, to } });
    return NextResponse.json({ message: `Sample ${body.type === "ALERT" ? "failure alert" : `"${eventTypeLabel(body.type)}" email`} sent to ${to.join(", ")}.` });
  } catch (err) {
    await logAudit({ action: "walmart_comms.sample_sent", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, success: false, metadata: { type: body.type, to, error: errorMessage(err) } });
    return jsonError(`The sample wasn't sent: ${errorMessage(err)}`, 502);
  }
}
