import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { walmartCreds } from "@/lib/walmart-comms/client";
import { lookupOrder } from "@/lib/walmart-comms/order-lookup";
import { orderLookupSchema } from "@/lib/walmart-comms/schemas";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";

// Reads one order from Walmart (read-only) and returns it with customer details removed.
export async function POST(req: Request) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, orderLookupSchema);
  if (body instanceof NextResponse) return body;
  try {
    const found = await lookupOrder(walmartCreds(await getSetting("walmartComms")), body.id);
    await logAudit({ action: "walmart_comms.order_looked_up", category: "TOOL", actorId: actor.id, actorEmail: actor.email, metadata: { id: body.id, found: !!found, foundBy: found?.foundBy ?? null } });
    if (!found) return jsonError(`Walmart has no order ${body.id} (looked it up as a purchase order and a customer order number).`, 404);
    return NextResponse.json(found);
  } catch (err) {
    await logAudit({ action: "walmart_comms.order_looked_up", category: "TOOL", actorId: actor.id, actorEmail: actor.email, success: false, metadata: { id: body.id, error: errorMessage(err) } });
    return jsonError(errorMessage(err), 502);
  }
}
