import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { WALMART_COMMS_RUN, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { MAX_UPLOAD_BYTES } from "@/lib/walmart-comms/item-sync/schemas";
import { readItemReport, reportText } from "@/lib/walmart-comms/item-sync/plan";
import { startItemSyncRun } from "@/lib/walmart-comms/item-sync/runner";

/** Run from an Item report downloaded from Seller Center (CSV, or a zip holding it). Read here and not kept. */
export async function POST(req: Request) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_RUN });
  if (actor instanceof NextResponse) return actor;
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  const full = form?.get("full") === "true";
  if (!(file instanceof File)) return jsonError("Choose the Item report file (.csv or .zip).");
  if (!/\.(csv|zip)$/i.test(file.name)) return jsonError("Upload the Item report as a .csv file, or the .zip holding it.");
  if (file.size > MAX_UPLOAD_BYTES) return jsonError("The file is larger than 20 MB.");
  try {
    const { rows, skipped } = readItemReport(await reportText(new Uint8Array(await file.arrayBuffer())));
    if (!rows.length) return jsonError("The report has no items in it.");
    const runId = await startItemSyncRun({ actor: { id: actor.id, email: actor.email }, trigger: "manual", full, upload: { fileName: file.name, rows } });
    return NextResponse.json({ ok: true, runId, rows: rows.length, skipped });
  } catch (err) {
    await logAudit({ action: "walmart_comms.item_sync.upload", category: "TOOL", actorId: actor.id, actorEmail: actor.email, success: false, metadata: { fileName: file.name, error: errorMessage(err) } });
    return jsonError(errorMessage(err));
  }
}
