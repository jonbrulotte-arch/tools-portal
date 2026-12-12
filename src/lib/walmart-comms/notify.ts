import type { WalmartEvent } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/crypto";
import { logAudit } from "@/lib/audit";
import { errorMessage } from "@/lib/api";
import { getBranding, type WalmartCommsSettings } from "@/lib/settings";
import { resolveGraphConfig, sendGraphMail, type GraphConfig } from "@/lib/graph-mail";
import { appUrl, walmartAlertEmail, walmartEventsEmail, type WalmartAlertItem, type WalmartEmailSection } from "@/lib/email-templates";
import { zonedParts } from "@/lib/timezone";
import { WALMART_EVENT_TYPES, eventTypeLabel, type WalmartEventType } from "@/lib/walmart-comms/types";
import type { Detail } from "@/lib/walmart-comms/detect";

// Emails events: immediate types after the check that found them, digest types in one daily summary. Recipients are
// the type's own, else the tool's default list. A send that fails leaves the events unsent, so the next check tries
// again (for up to a week). Every send is audit-logged.

export const TOOL_PATH = "/tools/walmart-comms";
const ACTOR_EMAIL = "walmart-comms schedule";
/** Unsent events older than this are no longer tried (they'd be stale news). */
const PENDING_DAYS = 7;

/** The tool's own Graph sender, else the platform's email. */
export async function walmartSender(s: WalmartCommsSettings): Promise<GraphConfig> {
  const g = s.graph;
  if (g.encTenantId && g.encClientId && g.encClientSecret && g.senderAddress) return { tenantId: decrypt(g.encTenantId), clientId: decrypt(g.encClientId), clientSecret: decrypt(g.encClientSecret), senderAddress: g.senderAddress, senderName: g.senderName };
  const platform = await resolveGraphConfig().catch(() => null);
  if (platform) return platform;
  throw new Error("No email sender is set up: add one in Settings → Email sender, or set up the platform's email (Admin → Settings → Email).");
}

/** Failure alerts go from the platform's email first, so they still arrive when the tool's own sender is what's failing. */
async function alertSender(s: WalmartCommsSettings): Promise<GraphConfig> {
  return (await resolveGraphConfig().catch(() => null)) ?? walmartSender(s);
}

export const recipientsFor = (s: WalmartCommsSettings, type: string) => {
  const own = s.types[type as WalmartEventType]?.to ?? [];
  return own.length ? own : s.defaultTo;
};

const details = (e: Pick<WalmartEvent, "data">): Detail[] => {
  const d = e.data as { details?: Detail[] } | null;
  return Array.isArray(d?.details) ? d.details : [];
};
const when = (d: Date, tz: string) => `${d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: tz })}`;
const ORDER = new Map<string, number>(WALMART_EVENT_TYPES.map((t, i) => [t.key, i]));

export function emailSections(events: Pick<WalmartEvent, "id" | "type" | "title" | "occurredAt" | "data" | "po" | "sku">[], tz: string): WalmartEmailSection[] {
  const byType = new Map<string, typeof events>();
  for (const e of events) byType.set(e.type, [...(byType.get(e.type) ?? []), e]);
  return [...byType.entries()]
    .sort(([a], [b]) => (ORDER.get(a) ?? 99) - (ORDER.get(b) ?? 99))
    .map(([type, list]) => ({
      label: eventTypeLabel(type),
      events: list.map((e) => ({ title: e.title, when: when(e.occurredAt, tz), details: details(e), url: appUrl(`${TOOL_PATH}/events?event=${encodeURIComponent(e.id)}`) })),
    }));
}

/** Sends events to their recipients, one email per recipient list. Records what was sent and what failed. */
export async function sendEvents(s: WalmartCommsSettings, events: WalmartEvent[], digest?: string): Promise<{ sent: number; failed: number; errors: string[] }> {
  const groups = new Map<string, { to: string[]; events: WalmartEvent[] }>();
  const noRecipients: string[] = [];
  for (const e of events) {
    const to = recipientsFor(s, e.type);
    if (!to.length) {
      noRecipients.push(e.id);
      continue;
    }
    const key = [...to].sort().join(",");
    groups.set(key, { to, events: [...(groups.get(key)?.events ?? []), e] });
  }
  if (noRecipients.length) await prisma.walmartEvent.updateMany({ where: { id: { in: noRecipients } }, data: { notifyError: "No recipients: add them in Settings → Notification types (or the default recipients)." } });
  let sent = 0;
  let failed = 0;
  const errors: string[] = [];
  const cfg = groups.size ? await walmartSender(s).catch((err: unknown) => err as Error) : null;
  for (const g of groups.values()) {
    const ids = g.events.map((e) => e.id);
    const meta = { to: g.to, events: ids.length, types: [...new Set(g.events.map((e) => e.type))], digest: digest ?? null };
    try {
      if (cfg instanceof Error) throw cfg;
      const { subject, html } = walmartEventsEmail(await getBranding(), { sections: emailSections(g.events, s.schedule.timezone), digest, eventsUrl: appUrl(`${TOOL_PATH}/events`) });
      await sendGraphMail(cfg!, { to: g.to.map((email) => ({ email })), subject, html });
      await prisma.walmartEvent.updateMany({ where: { id: { in: ids } }, data: { notifiedAt: new Date(), notifyError: null, sentTo: g.to } });
      await logAudit({ action: "walmart_comms.notified", category: "TOOL", actorEmail: ACTOR_EMAIL, metadata: { ...meta, subject }, ip: null, userAgent: null });
      sent += ids.length;
    } catch (err) {
      const error = errorMessage(err);
      await prisma.walmartEvent.updateMany({ where: { id: { in: ids } }, data: { notifyError: error } });
      await logAudit({ action: "walmart_comms.notified", category: "TOOL", actorEmail: ACTOR_EMAIL, success: false, metadata: { ...meta, error }, ip: null, userAgent: null });
      failed += ids.length;
      errors.push(error);
    }
  }
  return { sent, failed, errors };
}

const DIGEST_SOURCE = "digest";

/**
 * Emails unsent immediate events, and the daily summary once its hour has come (once a day; tried again at the next
 * check if it couldn't be sent). Returns the first send error, if any.
 */
export async function deliverPending(s: WalmartCommsSettings, now = new Date()): Promise<string | null> {
  const since = new Date(now.getTime() - PENDING_DAYS * 86_400_000);
  const errors: string[] = [];
  const immediate = await prisma.walmartEvent.findMany({ where: { delivery: "immediate", notifiedAt: null, createdAt: { gte: since } }, orderBy: { occurredAt: "asc" }, take: 1000 });
  if (immediate.length) errors.push(...(await sendEvents(s, immediate)).errors);

  const p = zonedParts(now, s.schedule.timezone);
  const check = await prisma.walmartCheck.findUnique({ where: { source: DIGEST_SOURCE } });
  const lastDate = (check?.state as { date?: string } | null)?.date;
  if (p.hour >= s.schedule.digestHour && lastDate !== p.date) {
    const digest = await prisma.walmartEvent.findMany({ where: { delivery: "digest", notifiedAt: null, createdAt: { gte: since } }, orderBy: { occurredAt: "asc" }, take: 2000 });
    const label = now.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: s.schedule.timezone });
    const r = digest.length ? await sendEvents(s, digest, label) : { failed: 0, errors: [] };
    errors.push(...r.errors);
    if (!r.failed) await prisma.walmartCheck.upsert({ where: { source: DIGEST_SOURCE }, create: { source: DIGEST_SOURCE, lastCheckedAt: now, lastSuccessAt: now, state: { date: p.date } }, update: { lastCheckedAt: now, lastSuccessAt: now, state: { date: p.date } } });
  }
  return errors[0] ?? null;
}

// ─── Failure alerts ───────────────────────────────────────────

export const REMINDER_MS = 24 * 60 * 60_000;
export type AlertState = { source: string; name: string; lastError: string | null; failingSince: Date | null; failureAlertedAt: Date | null };
export type AlertPlan = { failing: AlertState[]; reminders: AlertState[]; recovered: AlertState[] };

/** Which checks the alert after this one is about: started failing (or a new error), a daily reminder, working again. */
export function decideWalmartAlerts(before: AlertState[], outcomes: { source: string; error: string | null }[], now: Date): AlertPlan {
  const plan: AlertPlan = { failing: [], reminders: [], recovered: [] };
  const prior = new Map(before.map((b) => [b.source, b]));
  for (const o of outcomes) {
    const b = prior.get(o.source);
    if (!b) continue;
    if (o.error) {
      if (!(b.failureAlertedAt && b.lastError === o.error)) plan.failing.push({ ...b, lastError: o.error, failingSince: b.failingSince ?? now });
      else if (now.getTime() - b.failureAlertedAt.getTime() >= REMINDER_MS) plan.reminders.push({ ...b, lastError: o.error });
    } else if (b.failureAlertedAt) plan.recovered.push(b);
  }
  return plan;
}

export async function sendWalmartAlert(s: WalmartCommsSettings, to: string[], plan: AlertPlan, test = false) {
  const tz = s.schedule.timezone;
  const item = (a: AlertState, recovered: boolean): WalmartAlertItem => ({
    name: a.name,
    error: recovered ? undefined : (a.lastError ?? undefined),
    since: recovered ? `Failing from ${when(a.failingSince ?? new Date(), tz)}; working again now.` : `Failing since ${when(a.failingSince ?? new Date(), tz)}.`,
  });
  const { subject, html } = walmartAlertEmail(await getBranding(), { failing: plan.failing.map((a) => item(a, false)), reminders: plan.reminders.map((a) => item(a, false)), recovered: plan.recovered.map((a) => item(a, true)), url: appUrl(TOOL_PATH), test });
  await sendGraphMail(await alertSender(s), { to: to.map((email) => ({ email })), subject, html });
}

/** Sends the alert (when on) and records it; an alert that can't be sent is audit-logged and tried at the next check. */
export async function alertAfterCheck(s: WalmartCommsSettings, plan: AlertPlan, now: Date) {
  if (!s.alerts.enabled || !s.alerts.to.length || plan.failing.length + plan.reminders.length + plan.recovered.length === 0) return;
  const meta = { to: s.alerts.to, failing: plan.failing.map((a) => a.source), reminders: plan.reminders.map((a) => a.source), recovered: plan.recovered.map((a) => a.source) };
  try {
    await sendWalmartAlert(s, s.alerts.to, plan);
  } catch (err) {
    await logAudit({ action: "walmart_comms.alert_failed", category: "TOOL", actorEmail: ACTOR_EMAIL, success: false, metadata: { ...meta, error: errorMessage(err) }, ip: null, userAgent: null });
    return;
  }
  await prisma.$transaction([
    ...plan.failing.map((a) => prisma.walmartCheck.update({ where: { source: a.source }, data: { failureAlertedAt: now } })),
    ...plan.reminders.map((a) => prisma.walmartCheck.update({ where: { source: a.source }, data: { failureAlertedAt: now } })),
    ...plan.recovered.map((a) => prisma.walmartCheck.update({ where: { source: a.source }, data: { failureAlertedAt: null, failingSince: null } })),
  ]);
  await logAudit({ action: "walmart_comms.alert_sent", category: "TOOL", actorEmail: ACTOR_EMAIL, metadata: meta, ip: null, userAgent: null });
}

export function sampleAlertPlan(now = new Date()): AlertPlan {
  return {
    failing: [{ source: "orders", name: "Orders", lastError: "Walmart token request failed (401 Unauthorized): Invalid client credentials. Check the Client ID and Client Secret (Settings → Walmart API).", failingSince: now, failureAlertedAt: null }],
    reminders: [],
    recovered: [{ source: "items", name: "Items", lastError: null, failingSince: new Date(now.getTime() - 3 * 3_600_000), failureAlertedAt: now }],
  };
}

/** Settings → Send sample: an example email of one type, to the addresses on the form (nothing is recorded). */
export async function sendSampleEmail(s: WalmartCommsSettings, to: string[], event: WalmartEvent, digest: boolean) {
  const label = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: s.schedule.timezone });
  const { subject, html } = walmartEventsEmail(await getBranding(), { sections: emailSections([event], s.schedule.timezone), digest: digest ? label : undefined, eventsUrl: appUrl(`${TOOL_PATH}/events`), test: true });
  await sendGraphMail(await walmartSender(s), { to: to.map((email) => ({ email })), subject, html });
}
