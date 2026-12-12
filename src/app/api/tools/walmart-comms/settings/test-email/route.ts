import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { sendGraphMail } from "@/lib/graph-mail";
import { walmartSender } from "@/lib/walmart-comms/notify";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";

// Sends a short test email from the tool's sender (or the platform's email) to the person clicking.
export async function POST() {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  try {
    const cfg = await walmartSender(await getSetting("walmartComms"));
    await sendGraphMail(cfg, {
      to: [{ email: actor.email }],
      subject: "Walmart MP Comms Manager: test message",
      html: `<p style="font-family:Segoe UI,Arial,sans-serif">This is a test from the Walmart MP Comms Manager. Microsoft Graph sent it as <b>${cfg.senderAddress.replace(/[<>&"]/g, "")}</b>, so Walmart notifications can be delivered.</p>`,
    });
    await logAudit({ action: "walmart_comms.email_tested", category: "TOOL", actorId: actor.id, actorEmail: actor.email, metadata: { ok: true, sender: cfg.senderAddress } });
    return NextResponse.json({ message: `Test email sent from ${cfg.senderAddress} to ${actor.email}. Check your inbox.` });
  } catch (err) {
    await logAudit({ action: "walmart_comms.email_tested", category: "TOOL", actorId: actor.id, actorEmail: actor.email, success: false, metadata: { error: errorMessage(err) } });
    return jsonError(errorMessage(err), 502);
  }
}
