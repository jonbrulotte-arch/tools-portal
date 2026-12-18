import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { SALSIFY_TASKS_SETTINGS_PERMISSION, SALSIFY_TASKS_TOOL } from "@/lib/salsify-tasks/access";
import { translationTestSchema } from "@/lib/salsify-tasks/schemas";
import { testTranslation } from "@/lib/salsify-tasks/translations/runner";

/** Test translation: what a run would write for one product. Nothing is written to Salsify. */
export async function POST(req: Request) {
  const actor = await guard({ tool: SALSIFY_TASKS_TOOL, permission: SALSIFY_TASKS_SETTINGS_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, translationTestSchema);
  if (body instanceof NextResponse) return body;
  try {
    return NextResponse.json({ ok: true, ...(await testTranslation(body.productId, { id: actor.id, email: actor.email }, { all: body.all })) });
  } catch (err) {
    return jsonError(errorMessage(err));
  }
}
