import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Failure alerts after scheduled checks: first failure, quiet while unchanged, daily reminder, working again;
// never for Run now; an alert that can't be sent is tried again.
const enabled = !!process.env.TEST_DATABASE_URL;
const dir = mkdtempSync(path.join(tmpdir(), "auto-email-alerts-"));
const stub = path.join(dir, "rows.json");
process.env.AUTO_EMAILS_SQL_STUB = stub;
const columns = [{ name: "PO", type: "varchar" }];
const setRows = (rows: Record<string, unknown>[], error?: string) => writeFileSync(stub, JSON.stringify({ columns, rows, ...(error ? { error } : {}) }));

describe.skipIf(!enabled)("Automated Emails failure alerts (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { encrypt } = await import("@/lib/crypto");
  const { getSetting, setSetting, SETTING_DEFAULTS } = await import("@/lib/settings");
  const { runAutoEmail, runAllAutoEmails, runScheduledAutoEmails } = await import("@/lib/auto-emails/runner");
  const { clearGraphTokenCache } = await import("@/lib/graph-mail");

  const mail: { from: string; to: string[]; subject: string; html: string }[] = [];
  let alertsDown = false;
  let emailId = "";
  const alerts = () => mail.filter((m) => m.subject.startsWith("Automated Emails:"));
  const setAlerts = async (a: { enabled: boolean; to: string[] }) => setSetting("autoEmails", { ...(await getSetting("autoEmails")), alerts: a });

  beforeAll(async () => {
    await prisma.autoEmail.deleteMany();
    await prisma.autoEmailLog.deleteMany();
    await setSetting("email", { ...SETTING_DEFAULTS.email, tenantId: "", clientId: "", encClientSecret: null, senderAddress: "" });
    await setSetting("autoEmails", {
      ...SETTING_DEFAULTS.autoEmails,
      graph: { encTenantId: encrypt("t"), encClientId: encrypt("c"), encClientSecret: encrypt("s"), senderAddress: "edi-sender@example.com", senderName: "EDI" },
    });
    clearGraphTokenCache();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("/oauth2/v2.0/token")) return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }));
        const m = JSON.parse(String(init?.body)).message;
        if (alertsDown && m.subject.startsWith("Automated Emails:")) return new Response(JSON.stringify({ error: { code: "ErrorAccessDenied", message: "Access is denied" } }), { status: 403 });
        mail.push({ from: decodeURIComponent(url.split("/users/")[1].split("/")[0]), to: m.toRecipients.map((r: { emailAddress: { address: string } }) => r.emailAddress.address), subject: m.subject, html: m.body.content });
        return new Response(null, { status: 202 });
      }),
    );
    emailId = (await prisma.autoEmail.create({ data: { name: "Ship notices", enabled: true, to: ["buyer@partner.com"], cc: [], subject: "Ship notice", sqlQuery: "SELECT PO FROM Orders", keyColumns: ["PO"] } })).id;
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete process.env.AUTO_EMAILS_SQL_STUB;
    rmSync(dir, { recursive: true, force: true });
    await prisma.autoEmail.deleteMany();
    await setSetting("autoEmails", SETTING_DEFAULTS.autoEmails);
    await setSetting("email", SETTING_DEFAULTS.email);
  });

  it("emails edi@jsproducts.com when a scheduled check starts failing, once", async () => {
    setRows([], "Login failed for user 'edi'.");
    await runAllAutoEmails();
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ to: ["edi@jsproducts.com"], subject: "Automated Emails: 1 failing (Ship notices)" });
    // no platform email set up: sent from the tool's own sender
    expect(alerts()[0].from).toBe("edi-sender@example.com");
    expect(alerts()[0].html).toContain("Login failed for user &#39;edi&#39;.");
    const e = await prisma.autoEmail.findUniqueOrThrow({ where: { id: emailId } });
    expect(e.failingSince).not.toBeNull();
    expect(e.failureAlertedAt).not.toBeNull();
    // the same failure at the next check: nothing new to say
    await runAllAutoEmails();
    expect(alerts()).toHaveLength(1);
  });

  it("reminds once a day while it keeps failing, and alerts a changed error at once", async () => {
    await prisma.autoEmail.update({ where: { id: emailId }, data: { failureAlertedAt: new Date(Date.now() - 25 * 3_600_000) } });
    await runAllAutoEmails();
    expect(alerts().at(-1)!.subject).toBe("Automated Emails: still failing: Ship notices");
    setRows([], "Invalid column name 'ShipDate'.");
    await runAllAutoEmails();
    expect(alerts()).toHaveLength(3);
    expect(alerts().at(-1)!.subject).toBe("Automated Emails: 1 failing (Ship notices)");
  });

  it("never alerts Run now, and says when the email works again", async () => {
    setRows([], "Another error");
    expect(await runAutoEmail(emailId, "MANUAL", { id: null, email: "admin@example.com" })).toMatchObject({ status: "failed" });
    expect(alerts()).toHaveLength(3);
    setRows([{ PO: "A1" }]);
    await runAllAutoEmails();
    expect(alerts().at(-1)!.subject).toBe("Automated Emails: working again: Ship notices");
    const e = await prisma.autoEmail.findUniqueOrThrow({ where: { id: emailId } });
    expect([e.failingSince, e.failureAlertedAt]).toEqual([null, null]);
  });

  it("tries again at the next check when an alert can't be sent, and sends from the platform email when it's set up", async () => {
    setRows([], "Timeout");
    alertsDown = true;
    await runAllAutoEmails();
    expect(alerts()).toHaveLength(4);
    expect((await prisma.autoEmail.findUniqueOrThrow({ where: { id: emailId } })).failureAlertedAt).toBeNull();
    expect(await prisma.auditLog.findFirst({ where: { action: "auto_email.alert_failed" }, orderBy: { createdAt: "desc" } })).toMatchObject({ success: false });
    alertsDown = false;
    await setSetting("email", { ...SETTING_DEFAULTS.email, tenantId: "pt", clientId: "pc", encClientSecret: encrypt("ps"), senderAddress: "portal@example.com", senderName: "Portal" });
    clearGraphTokenCache();
    await runAllAutoEmails();
    expect(alerts()).toHaveLength(5);
    expect(alerts().at(-1)).toMatchObject({ from: "portal@example.com", subject: "Automated Emails: 1 failing (Ship notices)" });
  });

  it("sends nothing when alerts are off", async () => {
    await setAlerts({ enabled: false, to: ["edi@jsproducts.com"] });
    setRows([], "Yet another error");
    await runAllAutoEmails();
    expect(alerts()).toHaveLength(5);
    await setAlerts({ enabled: true, to: ["edi@jsproducts.com"] });
  });

  it("alerts once when the scheduled check can't run at all", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T18:15:00Z"));
    const spy = vi.spyOn(prisma.autoEmail, "findMany").mockRejectedValue(new Error("Can't reach database server"));
    try {
      await expect(runScheduledAutoEmails(new Date("2026-12-07T18:15:00Z"))).rejects.toThrow("Can't reach database server");
      await expect(runScheduledAutoEmails(new Date("2026-12-07T18:30:00Z"))).rejects.toThrow();
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
    const crashed = alerts().filter((m) => m.subject.includes("couldn't run"));
    expect(crashed).toHaveLength(1);
    expect(crashed[0].html).toContain("no automated emails were checked or sent");
  });
});
