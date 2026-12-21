import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { changeFilter } from "@/lib/shopify-listings/schemas";
import { changesWorkbook, xlsxResponse } from "@/lib/shopify-listings/export";

/** The Log with the current filters, as Excel (up to 50,000 rows). */
export async function GET(req: Request) {
  const user = await guard({ tool: LISTINGS_TOOL });
  if (user instanceof NextResponse) return user;
  const q = new URL(req.url).searchParams;
  const rows = await prisma.listingChange.findMany({ where: changeFilter(q), orderBy: { createdAt: "desc" }, take: 50_000, include: { store: { select: { name: true, shopDomain: true } } } });
  await logAudit({ action: "shopify_listings.log_exported", category: "TOOL", actorId: user.id, actorEmail: user.email, targetType: "ListingChange", metadata: { rows: rows.length, filters: Object.fromEntries(q) } });
  return xlsxResponse(await changesWorkbook(rows), `shopify-listing-log-${new Date().toISOString().slice(0, 10)}.xlsx`);
}
