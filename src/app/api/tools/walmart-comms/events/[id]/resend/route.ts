import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { jsonError } from "@/lib/api";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { recipientsFor, sendEvents } from "@/lib/walmart-comms/notify";
import { WALMART_COMMS_RUN, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";

// Emails one event (again) to its type's current recipients, whatever the type's delivery.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_RUN });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const event = await prisma.walmartEvent.findUnique({ where: { id } });
  if (!event) return jsonError("Event not found", 404);
  const s = await getSetting("walmartComms");
  const to = recipientsFor(s, event.type);
  const r = await sendEvents(s, [event]);
  const ok = r.sent === 1;
  await logAudit({ action: "walmart_comms.event_resent", category: "TOOL", actorId: actor.id, actorEmail: actor.email, success: ok, targetType: "WalmartEvent", targetId: id, metadata: { type: event.type, to, error: r.errors[0] ?? (ok ? null : "no recipients") } });
  if (!ok) return jsonError(r.errors[0] ?? "No recipients: add them in Settings → Notification types (or the default recipients).", 502);
  return NextResponse.json({ message: `Emailed to ${to.join(", ")}.` });
}
