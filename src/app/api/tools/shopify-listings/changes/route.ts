import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { changeFilter } from "@/lib/shopify-listings/schemas";

const PAGE_SIZE = 100;

/** The Log, newest first, 100 at a time. */
export async function GET(req: Request) {
  const user = await guard({ tool: LISTINGS_TOOL });
  if (user instanceof NextResponse) return user;
  const q = new URL(req.url).searchParams;
  const page = Math.max(0, Number(q.get("page")) || 0);
  const where = changeFilter(q);
  const [total, rows] = await Promise.all([
    prisma.listingChange.count({ where }),
    prisma.listingChange.findMany({ where, orderBy: { createdAt: "desc" }, skip: page * PAGE_SIZE, take: PAGE_SIZE, include: { store: { select: { name: true } } } }),
  ]);
  return NextResponse.json({
    total,
    pageSize: PAGE_SIZE,
    rows: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), store: r.store.name })),
  });
}
