import { describe, expect, it } from "vitest";
import { decideAlerts, REMINDER_MS, type AlertBefore } from "@/lib/auto-emails/alerts";
import { autoEmailAlertEmail } from "@/lib/email-templates";
import { autoEmailSettingsSchema } from "@/lib/auto-emails/schemas";
import { normalizeAutoEmails, SETTING_DEFAULTS, type AutoEmailSettings } from "@/lib/settings";

const now = new Date("2026-12-07T18:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const ok: AlertBefore = { id: "a", name: "Ship notices", lastStatus: "sent", lastError: null, failingSince: null, failureAlertedAt: null };

describe("which failures are alerted", () => {
  it("alerts the first failure", () => {
    const p = decideAlerts([ok], [{ id: "a", status: "failed", error: "Login failed", logId: "l1" }], now);
    expect(p.failing).toEqual([{ id: "a", name: "Ship notices", error: "Login failed", since: now, logId: "l1" }]);
    expect(p.reminders).toEqual([]);
  });

  it("stays quiet while it fails the same way, then reminds once a day", () => {
    const failing = { ...ok, lastStatus: "failed", lastError: "Login failed", failingSince: ago(REMINDER_MS + 60_000), failureAlertedAt: ago(60 * 60_000) };
    expect(decideAlerts([failing], [{ id: "a", status: "failed", error: "Login failed", logId: null }], now)).toEqual({ failing: [], reminders: [], recovered: [] });
    const day = { ...failing, failureAlertedAt: ago(REMINDER_MS) };
    const p = decideAlerts([day], [{ id: "a", status: "failed", error: "Login failed", logId: null }], now);
    expect(p.reminders).toHaveLength(1);
    expect(p.reminders[0].since).toEqual(day.failingSince);
  });

  it("alerts again when the error changes, or when an earlier failure was never alerted", () => {
    const failing = { ...ok, lastStatus: "failed", lastError: "Login failed", failingSince: ago(60_000), failureAlertedAt: ago(60_000) };
    expect(decideAlerts([failing], [{ id: "a", status: "failed", error: "Invalid column name 'X'", logId: null }], now).failing).toHaveLength(1);
    const unalerted = { ...failing, failureAlertedAt: null };
    expect(decideAlerts([unalerted], [{ id: "a", status: "failed", error: "Login failed", logId: null }], now).failing).toHaveLength(1);
  });

  it("says when an alerted email works again (sent or nothing new), and only then", () => {
    const alerted = { ...ok, lastStatus: "failed", lastError: "Login failed", failingSince: ago(3_600_000), failureAlertedAt: ago(3_600_000) };
    expect(decideAlerts([alerted], [{ id: "a", status: "nothing-new", error: null, logId: null }], now).recovered).toHaveLength(1);
    expect(decideAlerts([alerted], [{ id: "a", status: "sent", error: null, logId: "l2" }], now).recovered).toHaveLength(1);
    expect(decideAlerts([ok], [{ id: "a", status: "sent", error: null, logId: null }], now)).toEqual({ failing: [], reminders: [], recovered: [] });
  });
});

describe("the alert email", () => {
  const branding = SETTING_DEFAULTS.branding;
  const item = { name: "Open <POs>", error: "Login failed for user 'edi'", since: "Failing since Dec 7", url: "http://x/log?email=1" };

  it("names what's failing, escapes errors and links the log", () => {
    const { subject, html } = autoEmailAlertEmail(branding, { failing: [item], reminders: [], recovered: [], logUrl: "http://x/log" });
    expect(subject).toBe("Automated Emails: 1 failing (Open <POs>)");
    expect(html).toContain("Open &lt;POs&gt;");
    expect(html).toContain("Login failed for user &#39;edi&#39;");
    expect(html).toContain("http://x/log?email=1");
  });

  it("combines sections, marks tests and reports a check that couldn't run", () => {
    const r = autoEmailAlertEmail(branding, { failing: [], reminders: [item], recovered: [{ ...item, name: "Invoices", error: undefined }], crashed: "Can't reach database", logUrl: "http://x/log", test: true });
    expect(r.subject).toBe("[Test] Automated Emails: the scheduled check couldn't run; still failing: Open <POs>; working again: Invoices");
    expect(r.html).toContain("This is a test of the failure alert");
    expect(r.html).toContain("Still failing");
    expect(r.html).toContain("Working again");
    expect(autoEmailAlertEmail(branding, { failing: [], reminders: [], recovered: [item], logUrl: "x" }).subject).toBe("Automated Emails: working again: Open <POs>");
  });
});

describe("failure alert settings", () => {
  it("defaults to edi@jsproducts.com, also for settings saved before alerts existed", () => {
    expect(SETTING_DEFAULTS.autoEmails.alerts).toEqual({ enabled: true, to: ["edi@jsproducts.com"] });
    const { alerts: _a, ...old } = SETTING_DEFAULTS.autoEmails;
    void _a;
    expect(normalizeAutoEmails(old as AutoEmailSettings).alerts).toEqual({ enabled: true, to: ["edi@jsproducts.com"] });
  });

  it("needs a recipient when on", () => {
    const base = {
      enabled: true, intervalMinutes: 15, maxRowsPerEmail: 500, keyRetentionDays: 120, logRetentionDays: 180, dateFormat: "MM/DD/YYYY", timezone: "America/Los_Angeles",
      graph: { senderAddress: "", senderName: "" },
      sql: { server: "", port: 1433, database: "", authType: "sql", domain: "", encrypt: true, trustServerCertificate: false },
    };
    expect(autoEmailSettingsSchema.safeParse({ ...base, alerts: { enabled: true, to: [] } }).success).toBe(false);
    expect(autoEmailSettingsSchema.safeParse({ ...base, alerts: { enabled: false, to: [] } }).success).toBe(true);
    expect(autoEmailSettingsSchema.safeParse({ ...base, alerts: { enabled: true, to: ["EDI@jsproducts.com"] } }).data?.alerts.to).toEqual(["edi@jsproducts.com"]);
  });
});
