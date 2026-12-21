import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { getSetting } from "@/lib/settings";
import { LISTINGS_SETTINGS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { notifyTestSchema } from "@/lib/shopify-listings/schemas";
import { adminProductUrl, sendHeldEmail, sendZeroPriceEmail } from "@/lib/shopify-listings/notify";

/** Sends a sample held-products or $0.00-price email to the recipients on the form (saved or not). */
export async function POST(req: Request) {
  const user = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_SETTINGS_PERMISSION });
  if (user instanceof NextResponse) return user;
  const body = await parseBody(req, notifyTestSchema);
  if (body instanceof NextResponse) return body;
  const { kind, ...addresses } = body;
  const meta = { kind, to: addresses.to, replyTo: addresses.replyTo };
  const notify = { enabled: true, zeroPrice: true, ...addresses };
  try {
    if (kind === "zeroPrice") {
      await sendZeroPriceEmail(notify, {
        runId: "test",
        store: "Example store",
        runAt: new Date(),
        products: [
          { title: "Example product", zeroSkus: ["EXAMPLE-1"], adminUrl: adminProductUrl("example.myshopify.com", "gid://shopify/Product/1") },
          { title: "Another example", zeroSkus: ["EXAMPLE-2", "EXAMPLE-3"], adminUrl: adminProductUrl("example.myshopify.com", "gid://shopify/Product/2") },
        ],
        salsifyOrgId: (await getSetting("shopifyListings")).salsify.orgId,
        test: true,
      });
    } else {
      await sendHeldEmail(notify, { runId: "test", store: "Example store", runAt: new Date(), cap: 25, deleted: 25, held: 2, products: [{ title: "Example discontinued product", skus: ["EXAMPLE-1", "EXAMPLE-2"] }, { title: "Another example", skus: ["EXAMPLE-3"] }], test: true });
    }
    await logAudit({ action: "shopify_listings.notify_test", category: "SETTINGS", actorId: user.id, actorEmail: user.email, success: true, metadata: meta });
    return NextResponse.json({ ok: true });
  } catch (err) {
    await logAudit({ action: "shopify_listings.notify_test", category: "SETTINGS", actorId: user.id, actorEmail: user.email, success: false, metadata: { ...meta, error: errorMessage(err) } });
    return jsonError(`The test email wasn't sent: ${errorMessage(err)}`, 502);
  }
}
