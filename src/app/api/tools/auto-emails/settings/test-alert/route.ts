import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { getSetting } from "@/lib/settings";
import { AUTO_EMAILS_EDIT, AUTO_EMAILS_TOOL } from "@/lib/auto-emails/access";
import { alertTestSchema } from "@/lib/auto-emails/schemas";
import { sampleAlertPlan, sendAlertEmail } from "@/lib/auto-emails/alerts";

/** Sends a sample failure alert to the recipients on the form (saved or not). */
export async function POST(req: Request) {
  const user = await guard({ tool: AUTO_EMAILS_TOOL, permission: AUTO_EMAILS_EDIT });
  if (user instanceof NextResponse) return user;
  const body = await parseBody(req, alertTestSchema);
  if (body instanceof NextResponse) return body;
  const to = [...new Set(body.to)];
  try {
    await sendAlertEmail(await getSetting("autoEmails"), to, sampleAlertPlan(), undefined, true);
    await logAudit({ action: "auto_email.alert_test", category: "SETTINGS", actorId: user.id, actorEmail: user.email, success: true, metadata: { to } });
    return NextResponse.json({ message: `Test alert sent to ${to.join(", ")}.` });
  } catch (err) {
    await logAudit({ action: "auto_email.alert_test", category: "SETTINGS", actorId: user.id, actorEmail: user.email, success: false, metadata: { to, error: errorMessage(err) } });
    return jsonError(`The test alert wasn't sent: ${errorMessage(err)}`, 502);
  }
}
