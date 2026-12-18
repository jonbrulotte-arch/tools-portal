import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { getSetting } from "@/lib/settings";
import { salsifyProductUrl } from "@/lib/salsify";
import { SALSIFY_TASKS_TOOL } from "@/lib/salsify-tasks/access";
import { translationChangeFilter } from "@/lib/salsify-tasks/schemas";
import { translationsWorkbook } from "@/lib/salsify-tasks/export";
import { xlsxResponse } from "@/lib/shopify-listings/export";

/** The Log with the current filters, as Excel (up to 50,000 rows). */
export async function GET(req: Request) {
  const user = await guard({ tool: SALSIFY_TASKS_TOOL });
  if (user instanceof NextResponse) return user;
  const q = new URL(req.url).searchParams;
  const { orgId } = (await getSetting("salsifyTasks")).salsify;
  const rows = await prisma.salsifyTranslationChange.findMany({ where: translationChangeFilter(q), orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 50_000 });
  await logAudit({ action: "salsify_tasks.log_exported", category: "TOOL", actorId: user.id, actorEmail: user.email, targetType: "SalsifyTranslationChange", metadata: { rows: rows.length, filters: Object.fromEntries(q) } });
  return xlsxResponse(await translationsWorkbook(rows, (id) => salsifyProductUrl(orgId, id)), `salsify-translations-${new Date().toISOString().slice(0, 10)}.xlsx`);
}
