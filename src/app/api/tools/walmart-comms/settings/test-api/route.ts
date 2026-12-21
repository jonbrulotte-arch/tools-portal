import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { walmartCreds, walmartRequest } from "@/lib/walmart-comms/client";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";

// Gets a token with the saved keys and reads one page of the last week's orders.
export async function POST() {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  try {
    const c = walmartCreds(await getSetting("walmartComms"));
    const body = await walmartRequest<{ list?: { meta?: { totalCount?: number } } }>(c, "GET", `/v3/orders?createdStartDate=${encodeURIComponent(new Date(Date.now() - 7 * 86_400_000).toISOString())}&limit=1`);
    const n = body.list?.meta?.totalCount;
    await logAudit({ action: "walmart_comms.api_tested", category: "TOOL", actorId: actor.id, actorEmail: actor.email, metadata: { ok: true } });
    return NextResponse.json({ message: `Connected to Walmart.${typeof n === "number" ? ` ${n.toLocaleString("en-US")} order${n === 1 ? "" : "s"} in the last 7 days.` : ""}` });
  } catch (err) {
    await logAudit({ action: "walmart_comms.api_tested", category: "TOOL", actorId: actor.id, actorEmail: actor.email, success: false, metadata: { error: errorMessage(err) } });
    return jsonError(errorMessage(err), 502);
  }
}
