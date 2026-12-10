import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { WALMART_COMMS_RUN, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { startCleanupScan } from "@/lib/walmart-comms/sku-cleanup/runner";

/** Scan now from Walmart's Item report (in the mode set in Settings: in Live, the matches are retired). */
export async function POST() {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_RUN });
  if (actor instanceof NextResponse) return actor;
  try {
    return NextResponse.json({ ok: true, runId: await startCleanupScan({ actor: { id: actor.id, email: actor.email }, trigger: "manual" }) });
  } catch (err) {
    return jsonError(errorMessage(err));
  }
}
