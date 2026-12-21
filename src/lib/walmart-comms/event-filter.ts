import type { Prisma } from "@prisma/client";
import { WALMART_EVENT_KEYS } from "@/lib/walmart-comms/types";
import type { EventQuery } from "@/lib/walmart-comms/schemas";

export const EVENT_STATUSES = [
  { value: "sent", label: "Emailed" },
  { value: "pending", label: "Waiting to be emailed" },
  { value: "failed", label: "Email failed" },
  { value: "off", label: "Not emailed (type off)" },
] as const;

const day = (v: string | undefined, end = false) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T${end ? "23:59:59.999" : "00:00:00"}Z`) : undefined);

/** Filters shared by the Events tab and its CSV export. */
export function eventWhere(q: EventQuery): Prisma.WalmartEventWhereInput {
  const where: Prisma.WalmartEventWhereInput = {};
  if (q.type && (WALMART_EVENT_KEYS as string[]).includes(q.type)) where.type = q.type;
  if (q.status === "sent") where.notifiedAt = { not: null };
  if (q.status === "pending") Object.assign(where, { notifiedAt: null, notifyError: null, delivery: { not: "off" } });
  if (q.status === "failed") Object.assign(where, { notifiedAt: null, notifyError: { not: null }, delivery: { not: "off" } });
  if (q.status === "off") where.delivery = "off";
  const term = q.q?.trim().slice(0, 100);
  if (term) where.OR = [{ po: { contains: term, mode: "insensitive" } }, { customerOrderId: { contains: term, mode: "insensitive" } }, { returnOrderId: { contains: term, mode: "insensitive" } }, { sku: { contains: term, mode: "insensitive" } }, { title: { contains: term, mode: "insensitive" } }];
  const from = day(q.from);
  const to = day(q.to, true);
  if (from || to) where.occurredAt = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
  return where;
}
