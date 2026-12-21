import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { SALSIFY_TASKS_RUN_PERMISSION, SALSIFY_TASKS_TOOL } from "@/lib/salsify-tasks/access";
import { startTranslationRun } from "@/lib/salsify-tasks/translations/runner";

/** Run now: translates and writes to Salsify; the run continues in the background. */
export async function POST() {
  const actor = await guard({ tool: SALSIFY_TASKS_TOOL, permission: SALSIFY_TASKS_RUN_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  try {
    const runId = await startTranslationRun({ actor: { id: actor.id, email: actor.email }, trigger: "manual" });
    return NextResponse.json({ ok: true, runId });
  } catch (err) {
    return jsonError(errorMessage(err));
  }
}
