import type { Metadata } from "next";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { eventWhere } from "@/lib/walmart-comms/event-filter";
import type { EventQuery } from "@/lib/walmart-comms/schemas";
import { WALMART_COMMS_RUN, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { EventsClient } from "./events-client";

export const metadata: Metadata = { title: "Walmart events" };

const PAGE_SIZE = 50;

export default async function WalmartEventsPage({ searchParams }: { searchParams: Promise<EventQuery> }) {
  const user = await requireTool(WALMART_COMMS_TOOL);
  const sp = await searchParams;
  const where = sp.event ? { id: sp.event } : eventWhere(sp);
  const page = Math.max(1, Number(sp.page) || 1);
  const [total, events] = await Promise.all([prisma.walmartEvent.count({ where }), prisma.walmartEvent.findMany({ where, orderBy: { occurredAt: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE })]);
  return (
    <EventsClient
      canResend={user.can(WALMART_COMMS_RUN)}
      single={!!sp.event}
      filters={{ type: sp.type ?? "", status: sp.status ?? "", q: sp.q ?? "", from: sp.from ?? "", to: sp.to ?? "" }}
      page={page}
      pages={Math.max(1, Math.ceil(total / PAGE_SIZE))}
      total={total}
      events={events.map((e) => ({
        id: e.id,
        type: e.type,
        title: e.title,
        occurredAt: e.occurredAt.toISOString(),
        po: e.po,
        customerOrderId: e.customerOrderId,
        returnOrderId: e.returnOrderId,
        sku: e.sku,
        details: ((e.data as { details?: { label: string; value: string }[] } | null)?.details ?? []).slice(0, 30),
        delivery: e.delivery as "off" | "immediate" | "digest",
        notifiedAt: e.notifiedAt?.toISOString() ?? null,
        notifyError: e.notifyError,
        sentTo: e.sentTo,
      }))}
    />
  );
}
