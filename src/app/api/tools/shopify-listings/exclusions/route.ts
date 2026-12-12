import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { parseBody } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { toCsv } from "@/lib/csv";
import { LISTINGS_EXCLUSIONS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { exclusionsAddSchema, exclusionsDeleteSchema, parseSkus } from "@/lib/shopify-listings/schemas";

/** The exclusion list (JSON, or CSV with ?format=csv). */
export async function GET(req: Request) {
  const user = await guard({ tool: LISTINGS_TOOL });
  if (user instanceof NextResponse) return user;
  const rows = await prisma.listingExclusion.findMany({ orderBy: { sku: "asc" } });
  if (new URL(req.url).searchParams.get("format") === "csv") {
    const csv = toCsv(["SKU", "Note", "Added by", "Added (UTC)"], rows.map((r) => [r.sku, r.note ?? "", r.addedBy ?? "", r.createdAt.toISOString().slice(0, 16).replace("T", " ")]));
    return new NextResponse(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="shopify-listing-exclusions-${new Date().toISOString().slice(0, 10)}.csv"`, "Cache-Control": "no-store" } });
  }
  return NextResponse.json({ rows: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) });
}

/** Adds SKUs (pasted, or the text of a CSV); ones already on the list are left as they are. */
export async function POST(req: Request) {
  const user = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_EXCLUSIONS_PERMISSION });
  if (user instanceof NextResponse) return user;
  const body = await parseBody(req, exclusionsAddSchema);
  if (body instanceof NextResponse) return body;
  const skus = parseSkus(body.skus);
  if (!skus.length) return NextResponse.json({ error: "No SKUs found in what you entered." }, { status: 400 });
  const res = await prisma.listingExclusion.createMany({ data: skus.map((sku) => ({ sku, note: body.note || null, addedBy: user.email })), skipDuplicates: true });
  await logAudit({ action: "shopify_listings.exclusions_added", category: "TOOL", actorId: user.id, actorEmail: user.email, targetType: "ListingExclusion", metadata: { added: res.count, already: skus.length - res.count, skus: skus.slice(0, 200), note: body.note || null } });
  return NextResponse.json({ ok: true, added: res.count, already: skus.length - res.count });
}

export async function DELETE(req: Request) {
  const user = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_EXCLUSIONS_PERMISSION });
  if (user instanceof NextResponse) return user;
  const body = await parseBody(req, exclusionsDeleteSchema);
  if (body instanceof NextResponse) return body;
  const rows = await prisma.listingExclusion.findMany({ where: { id: { in: body.ids } }, select: { sku: true } });
  const res = await prisma.listingExclusion.deleteMany({ where: { id: { in: body.ids } } });
  await logAudit({ action: "shopify_listings.exclusions_removed", category: "TOOL", actorId: user.id, actorEmail: user.email, targetType: "ListingExclusion", metadata: { removed: res.count, skus: rows.map((r) => r.sku).slice(0, 200) } });
  return NextResponse.json({ ok: true, removed: res.count });
}
