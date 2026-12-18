import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { parseBody } from "@/lib/api";
import { getSetting, setSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { SALSIFY_TASKS_SETTINGS_PERMISSION, SALSIFY_TASKS_TOOL } from "@/lib/salsify-tasks/access";
import { salsifyTasksSettingsSchema } from "@/lib/salsify-tasks/schemas";

export async function PATCH(req: Request) {
  const actor = await guard({ tool: SALSIFY_TASKS_TOOL, permission: SALSIFY_TASKS_SETTINGS_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, salsifyTasksSettingsSchema);
  if (body instanceof NextResponse) return body;
  const before = await getSetting("salsifyTasks");
  const after = await setSetting("salsifyTasks", body);
  await logAudit({ action: "salsify_tasks.settings_updated", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, targetType: "Setting", targetId: "salsifyTasks", metadata: { before, after } });
  return NextResponse.json({ ok: true });
}
