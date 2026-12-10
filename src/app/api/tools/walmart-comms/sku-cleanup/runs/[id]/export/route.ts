import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { jsonError } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { cleanupCsv, isItemStatus } from "@/lib/walmart-comms/sku-cleanup/export";

// Every SKU of a SKU Clean Up run as CSV, following the page's Show filter (?status=).
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const raw = new URL(req.url).searchParams.get("status");
  const status = isItemStatus(raw) ? raw : null;
  const out = await cleanupCsv(id, status);
  if (!out) return jsonError("Run not found", 404);
  await logAudit({ action: "walmart_comms.sku_cleanup.exported", category: "TOOL", actorId: actor.id, actorEmail: actor.email, targetType: "WalmartCleanupRun", targetId: id, metadata: { status, rows: out.rows } });
  return new NextResponse(out.csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${out.fileName}"` } });
}
