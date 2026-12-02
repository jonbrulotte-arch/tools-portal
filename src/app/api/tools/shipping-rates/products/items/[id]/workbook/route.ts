import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { jsonError } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { SHIPPING_TOOL } from "@/lib/shipping/access";
import { productBlendWorkbook } from "@/lib/shipping/blend-workbook";
import { xlsxResponse } from "@/lib/packaging/http";

// One product's blended cost, worked out step by step, as a workbook (for validating the method).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await guard({ tool: SHIPPING_TOOL });
  if (user instanceof NextResponse) return user;
  const { id } = await params;
  const out = await productBlendWorkbook(id);
  if (!out) return jsonError("Product not found", 404);
  if ("error" in out) return jsonError(out.error, 409);
  await logAudit({ action: "shipping.blend_workbook_exported", category: "TOOL", actorId: user.id, actorEmail: user.email, metadata: { itemId: id, fileName: out.fileName } });
  return xlsxResponse(out.buf, out.fileName);
}
