import { prisma } from "@/lib/prisma";
import { getBranding, type ShopifyListingsSettings } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { errorMessage } from "@/lib/api";
import { resolveGraphConfig, sendGraphMail } from "@/lib/graph-mail";
import { appUrl, listingsHeldEmail, type HeldProduct } from "@/lib/email-templates";

// The email sent when a live run holds products over a store's deletion cap, through the platform's Microsoft Graph
// email (Admin → Settings → Email). It never fails the run: a problem is returned as a note.

type Actor = { id: string | null; email: string };

/** Sends the held-products email. Throws when email isn't set up or Graph refuses it. */
export async function sendHeldEmail(n: ShopifyListingsSettings["notify"], info: { runId: string; store: string; runAt: Date; cap: number; deleted: number; held: number; products: HeldProduct[]; test?: boolean }) {
  const cfg = await resolveGraphConfig();
  if (!cfg) throw new Error("the platform's email isn't set up (Admin → Settings → Email)");
  if (!n.to.length) throw new Error("no recipients are set (Settings → Notifications)");
  const { subject, html } = listingsHeldEmail(await getBranding(), {
    ...info,
    runAt: info.runAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Los_Angeles" }) + " Pacific",
    url: appUrl(`/tools/shopify-listings/log?run=${encodeURIComponent(info.runId)}&status=HELD_CAP`),
    overviewUrl: appUrl("/tools/shopify-listings"),
  });
  await sendGraphMail(cfg, { to: n.to.map((email) => ({ email })), replyTo: n.replyTo ? [{ email: n.replyTo }] : undefined, subject, html });
}

/** After a live run that held products: emails the recipients. Returns a note for the run when it couldn't. */
export async function notifyHeld(s: ShopifyListingsSettings, runId: string, store: { id: string; name: string; maxDeletesPerRun: number }, deleted: number, actor: Actor): Promise<string | null> {
  if (!s.notify.enabled) return null;
  const held = await prisma.listingChange.findMany({ where: { runId, status: "HELD_CAP" }, orderBy: { createdAt: "asc" }, select: { title: true, skus: true } });
  if (!held.length) return null;
  const run = await prisma.listingRun.findUnique({ where: { id: runId }, select: { createdAt: true } });
  const meta = { runId, store: store.name, held: held.length, to: s.notify.to, replyTo: s.notify.replyTo };
  try {
    await sendHeldEmail(s.notify, { runId, store: store.name, runAt: run?.createdAt ?? new Date(), cap: store.maxDeletesPerRun, deleted, held: held.length, products: held });
    await logAudit({ action: "shopify_listings.held_notified", category: "SHOPIFY", actorId: actor.id, actorEmail: actor.email, success: true, targetType: "ListingStore", targetId: store.id, metadata: meta });
    return null;
  } catch (err) {
    await logAudit({ action: "shopify_listings.held_notified", category: "SHOPIFY", actorId: actor.id, actorEmail: actor.email, success: false, targetType: "ListingStore", targetId: store.id, metadata: { ...meta, error: errorMessage(err) } });
    return `Couldn't send the held-products email: ${errorMessage(err)}.`;
  }
}
