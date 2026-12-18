import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { SALSIFY_TASKS_TOOL } from "@/lib/salsify-tasks/access";
import { translationChangeFilter } from "@/lib/salsify-tasks/schemas";

const PAGE_SIZE = 100;

/** The Translations Log, newest first, 100 at a time. */
export async function GET(req: Request) {
  const user = await guard({ tool: SALSIFY_TASKS_TOOL });
  if (user instanceof NextResponse) return user;
  const q = new URL(req.url).searchParams;
  const page = Math.max(0, Number(q.get("page")) || 0);
  const where = translationChangeFilter(q);
  const [total, rows] = await Promise.all([prisma.salsifyTranslationChange.count({ where }), prisma.salsifyTranslationChange.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: page * PAGE_SIZE, take: PAGE_SIZE })]);
  return NextResponse.json({ total, pageSize: PAGE_SIZE, rows: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) });
}
