import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { retireSchema } from "@/lib/walmart-comms/sku-cleanup/schemas";
import { startRetire } from "@/lib/walmart-comms/sku-cleanup/runner";

/** Retires a finished run's found SKUs on Walmart (the ones chosen, or all). Can't be undone from here. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, retireSchema);
  if (body instanceof NextResponse) return body;
  const { id } = await params;
  try {
    return NextResponse.json({ ok: true, ...(await startRetire(id, body.all ? "all" : body.skus!, { id: actor.id, email: actor.email })) });
  } catch (err) {
    return jsonError(errorMessage(err));
  }
}
