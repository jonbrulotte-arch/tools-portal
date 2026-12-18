import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { SALSIFY_TASKS_RUN_PERMISSION, SALSIFY_TASKS_TOOL } from "@/lib/salsify-tasks/access";
import { stopSalsifyTaskRun } from "@/lib/salsify-tasks/translations/runner";

/** Stops a running run: it ends at its next check; one that stopped responding is marked failed now. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: SALSIFY_TASKS_TOOL, permission: SALSIFY_TASKS_RUN_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    return NextResponse.json({ ok: true, ...(await stopSalsifyTaskRun(id, { id: actor.id, email: actor.email })) });
  } catch (err) {
    return jsonError(errorMessage(err));
  }
}
