import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { parseBody } from "@/lib/api";
import { encrypt } from "@/lib/crypto";
import { getSetting, setSetting, type WalmartCommsSettings } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { clearGraphTokenCache } from "@/lib/graph-mail";
import { walmartSettingsSchema } from "@/lib/walmart-comms/schemas";
import { clearWalmartTokenCache } from "@/lib/walmart-comms/client";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";

const set = (v: string | null) => (v ? "set" : null);
const redact = (s: WalmartCommsSettings) => ({
  ...s,
  api: { encClientId: set(s.api.encClientId), encClientSecret: set(s.api.encClientSecret) },
  graph: { ...s.graph, encTenantId: set(s.graph.encTenantId), encClientId: set(s.graph.encClientId), encClientSecret: set(s.graph.encClientSecret) },
});
/** A newly typed value is encrypted; blank keeps what's saved. */
const keepOr = (typed: string | undefined, saved: string | null) => (typed ? encrypt(typed) : saved);
const unique = (a: string[]) => [...new Set(a)];

export async function PATCH(req: Request) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, walmartSettingsSchema);
  if (body instanceof NextResponse) return body;
  const before = await getSetting("walmartComms");
  const value: WalmartCommsSettings = {
    api: { encClientId: keepOr(body.api.clientId, before.api.encClientId), encClientSecret: keepOr(body.api.clientSecret, before.api.encClientSecret) },
    graph: body.graph.clear
      ? { encTenantId: null, encClientId: null, encClientSecret: null, senderAddress: "", senderName: "" }
      : {
          encTenantId: keepOr(body.graph.tenantId, before.graph.encTenantId),
          encClientId: keepOr(body.graph.clientId, before.graph.encClientId),
          encClientSecret: keepOr(body.graph.clientSecret, before.graph.encClientSecret),
          senderAddress: body.graph.senderAddress,
          senderName: body.graph.senderName,
        },
    schedule: body.schedule,
    defaultTo: unique(body.defaultTo),
    types: Object.fromEntries(Object.entries(body.types).map(([k, v]) => [k, { delivery: v.delivery, to: unique(v.to) }])) as WalmartCommsSettings["types"],
    thresholds: body.thresholds,
    alerts: { enabled: body.alerts.enabled, to: unique(body.alerts.to) },
    retentionDays: body.retentionDays,
  };
  await setSetting("walmartComms", value);
  if (JSON.stringify(value.api) !== JSON.stringify(before.api)) clearWalmartTokenCache();
  if (JSON.stringify(value.graph) !== JSON.stringify(before.graph)) clearGraphTokenCache();
  await logAudit({ action: "walmart_comms.settings_updated", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, targetType: "Setting", targetId: "walmartComms", metadata: { before: redact(before), after: redact(value) } });
  return NextResponse.json({ ok: true });
}
