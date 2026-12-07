import { prisma } from "@/lib/prisma";
import { getBranding, type AutoEmailSettings } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { errorMessage } from "@/lib/api";
import { resolveGraphConfig, sendGraphMail, type GraphConfig } from "@/lib/graph-mail";
import { appUrl, autoEmailAlertEmail, type AutoEmailAlertItem } from "@/lib/email-templates";

// Failure alerts (Settings → Failure alerts): after each scheduled check, one email to the alert recipients about
// automated emails that started failing (or whose error changed), a daily reminder for ones still failing the same
// way, and a note for ones working again. Manual runs and tests never alert: whoever ran them saw the result.
// An alert that can't be sent is audit-logged and tried again at the next check; it never fails the check.

export const REMINDER_MS = 24 * 60 * 60_000;
const ACTOR = { id: null, email: "auto-emails alerts" };

/** An automated email's alert state before the check. */
export type AlertBefore = { id: string; name: string; lastStatus: string | null; lastError: string | null; failingSince: Date | null; failureAlertedAt: Date | null };
/** What the check did for it. */
export type AlertOutcome = { id: string; status: "sent" | "nothing-new" | "failed"; error: string | null; logId: string | null };
export type AlertItem = { id: string; name: string; error: string | null; since: Date; logId: string | null };
export type AlertPlan = { failing: AlertItem[]; reminders: AlertItem[]; recovered: AlertItem[] };

/** Which automated emails the alert after a check is about. */
export function decideAlerts(before: AlertBefore[], outcomes: AlertOutcome[], now: Date): AlertPlan {
  const plan: AlertPlan = { failing: [], reminders: [], recovered: [] };
  const prior = new Map(before.map((b) => [b.id, b]));
  for (const o of outcomes) {
    const b = prior.get(o.id);
    if (!b) continue;
    if (o.status === "failed") {
      const same = b.lastStatus === "failed" && b.lastError === o.error && b.failureAlertedAt != null;
      if (!same) plan.failing.push({ id: o.id, name: b.name, error: o.error, since: now, logId: o.logId });
      else if (now.getTime() - b.failureAlertedAt!.getTime() >= REMINDER_MS) plan.reminders.push({ id: o.id, name: b.name, error: o.error, since: b.failingSince ?? b.failureAlertedAt!, logId: o.logId });
    } else if (b.failureAlertedAt) {
      plan.recovered.push({ id: o.id, name: b.name, error: null, since: b.failingSince ?? b.failureAlertedAt, logId: o.logId });
    }
  }
  return plan;
}

const when = (d: Date) => d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Los_Angeles" }) + " Pacific";

/** The platform's email (Admin → Settings → Email), else the tool's own sender: the alert may be about that sender. */
async function alertSender(s: AutoEmailSettings): Promise<GraphConfig> {
  const platform = await resolveGraphConfig().catch(() => null);
  if (platform) return platform;
  const { graphConfigFrom } = await import("@/lib/auto-emails/runner");
  return graphConfigFrom(s);
}

/** Builds and sends one alert. Throws when no sender is set up or Graph refuses it. */
export async function sendAlertEmail(s: AutoEmailSettings, to: string[], plan: AlertPlan, crashed?: string, test = false) {
  const item = (i: AlertItem, recovered: boolean): AutoEmailAlertItem => ({
    name: i.name,
    error: i.error ?? undefined,
    since: recovered ? `Failing from ${when(i.since)}; working again now.` : `Failing since ${when(i.since)}.`,
    url: appUrl(recovered ? `/tools/auto-emails/emails/${encodeURIComponent(i.id)}` : `/tools/auto-emails/log?email=${encodeURIComponent(i.id)}&status=FAILED`),
  });
  const { subject, html } = autoEmailAlertEmail(await getBranding(), {
    failing: plan.failing.map((i) => item(i, false)),
    reminders: plan.reminders.map((i) => item(i, false)),
    recovered: plan.recovered.map((i) => item(i, true)),
    crashed,
    logUrl: appUrl("/tools/auto-emails/log?status=FAILED"),
    test,
  });
  await sendGraphMail(await alertSender(s), { to: to.map((email) => ({ email })), subject, html });
}

/** After a scheduled check: emails what changed and records it. Returns false when the alert couldn't be sent. */
export async function alertAfterCheck(s: AutoEmailSettings, before: AlertBefore[], outcomes: AlertOutcome[], now = new Date()): Promise<boolean> {
  if (!s.alerts.enabled || !s.alerts.to.length) return true;
  const plan = decideAlerts(before, outcomes, now);
  const n = plan.failing.length + plan.reminders.length + plan.recovered.length;
  if (!n) return true;
  const meta = { to: s.alerts.to, failing: plan.failing.map((i) => i.name), reminders: plan.reminders.map((i) => i.name), recovered: plan.recovered.map((i) => i.name) };
  try {
    await sendAlertEmail(s, s.alerts.to, plan);
  } catch (err) {
    // nothing recorded, so the next check tries again
    await logAudit({ action: "auto_email.alert_failed", category: "TOOL", actorEmail: ACTOR.email, success: false, metadata: { ...meta, error: errorMessage(err) }, ip: null, userAgent: null });
    return false;
  }
  await prisma.$transaction([
    ...plan.failing.map((i) => prisma.autoEmail.update({ where: { id: i.id }, data: { failingSince: now, failureAlertedAt: now } })),
    ...plan.reminders.map((i) => prisma.autoEmail.update({ where: { id: i.id }, data: { failureAlertedAt: now } })),
    ...plan.recovered.map((i) => prisma.autoEmail.update({ where: { id: i.id }, data: { failingSince: null, failureAlertedAt: null } })),
  ]);
  await logAudit({ action: "auto_email.alert_sent", category: "TOOL", actorEmail: ACTOR.email, metadata: meta, ip: null, userAgent: null });
  return true;
}

const g = globalThis as unknown as { __autoEmailsCrashAlert?: { error: string; at: number } };

/** The scheduled check couldn't run at all: one alert per distinct error, at most once a day. */
export async function alertCrashed(s: AutoEmailSettings, err: unknown, now = new Date()) {
  if (!s.alerts.enabled || !s.alerts.to.length) return;
  const error = errorMessage(err).slice(0, 2000);
  const last = g.__autoEmailsCrashAlert;
  if (last && last.error === error && now.getTime() - last.at < REMINDER_MS) return;
  try {
    await sendAlertEmail(s, s.alerts.to, { failing: [], reminders: [], recovered: [] }, error);
    g.__autoEmailsCrashAlert = { error, at: now.getTime() };
    await logAudit({ action: "auto_email.alert_sent", category: "TOOL", actorEmail: ACTOR.email, metadata: { to: s.alerts.to, crashed: error }, ip: null, userAgent: null });
  } catch (e) {
    await logAudit({ action: "auto_email.alert_failed", category: "TOOL", actorEmail: ACTOR.email, success: false, metadata: { to: s.alerts.to, crashed: error, error: errorMessage(e) }, ip: null, userAgent: null }).catch(() => {});
  }
}

/** A sample alert for Settings → Send test alert. */
export function sampleAlertPlan(now = new Date()): AlertPlan {
  const hours = (h: number) => new Date(now.getTime() - h * 3_600_000);
  return {
    failing: [{ id: "sample-1", name: "Daily ship notices", error: "Couldn't connect to SQL Server: connection timed out (ETIMEOUT).", since: now, logId: null }],
    reminders: [{ id: "sample-2", name: "Open purchase orders", error: "Invalid column name 'ShipDate'.", since: hours(26), logId: null }],
    recovered: [{ id: "sample-3", name: "Backorder report", error: null, since: hours(3), logId: null }],
  };
}

/** Called with the scheduler's check: the state alerts compare against. */
export function alertStateOf(ids: string[]) {
  return prisma.autoEmail.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, lastStatus: true, lastError: true, failingSince: true, failureAlertedAt: true } });
}
