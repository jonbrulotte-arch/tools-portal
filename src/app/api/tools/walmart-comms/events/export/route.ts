import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { toCsv } from "@/lib/csv";
import { eventWhere } from "@/lib/walmart-comms/event-filter";
import { eventTypeLabel } from "@/lib/walmart-comms/types";
import { WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";

// The events as CSV (same filters as the Events tab, newest first, up to 20,000).
export async function GET(req: Request) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL });
  if (actor instanceof NextResponse) return actor;
  const where = eventWhere(Object.fromEntries(new URL(req.url).searchParams));
  const events = await prisma.walmartEvent.findMany({ where, orderBy: { occurredAt: "desc" }, take: 20_000 });
  await logAudit({ action: "walmart_comms.events_exported", category: "TOOL", actorId: actor.id, actorEmail: actor.email, metadata: { rows: events.length } });
  const details = (d: unknown) => ((d as { details?: { label: string; value: string }[] } | null)?.details ?? []).map((x) => `${x.label}: ${x.value}`).join(" | ");
  const csv = toCsv(
    ["occurred_utc", "type", "title", "po", "customer_order", "return_order", "sku", "details", "delivery", "emailed_utc", "emailed_to", "email_error"],
    events.map((e) => [e.occurredAt.toISOString(), eventTypeLabel(e.type), e.title, e.po, e.customerOrderId, e.returnOrderId, e.sku, details(e.data), e.delivery, e.notifiedAt?.toISOString() ?? "", e.sentTo.join("; "), e.notifyError ?? ""]),
  );
  return new NextResponse(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="walmart-events-${new Date().toISOString().slice(0, 10)}.csv"` } });
}
