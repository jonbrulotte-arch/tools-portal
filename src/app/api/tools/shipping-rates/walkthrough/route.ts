import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { getSetting } from "@/lib/settings";
import { fetchSalsifyProduct } from "@/lib/salsify";
import { getUserSecret } from "@/lib/user-credentials";
import { walkthroughSchema } from "@/lib/shipping/product-schema";
import { SHIPPING_TOOL } from "@/lib/shipping/access";
import { runWalkthrough } from "@/lib/shipping/walkthrough-view";

// SKU walk-through: looks the part up in Salsify, quotes it live from every warehouse and explains its blended cost.
export async function POST(req: Request) {
  const user = await guard({ tool: SHIPPING_TOOL });
  if (user instanceof NextResponse) return user;
  const body = await parseBody(req, walkthroughSchema);
  if (body instanceof NextResponse) return body;
  const key = await getUserSecret(user.id, "salsify");
  if (!key) return jsonError("Add your Salsify API key in My Profile first.", 400);
  const s = await getSetting("shippingRates");
  const audit = (success: boolean, metadata: Record<string, unknown>) =>
    logAudit({ action: "shipping.sku_walkthrough", category: "TOOL", actorId: user.id, actorEmail: user.email, success, metadata: { partNumber: body.partNumber, ...metadata } });
  try {
    const product = await fetchSalsifyProduct(key, s.salsify.orgId, body.partNumber, s.salsify.fields);
    if (!product) {
      await audit(false, { found: false });
      return jsonError(`Part ${body.partNumber} wasn't found in Salsify.`, 404);
    }
    if (product.weight == null || !(product.weight > 0)) {
      await audit(false, { found: true, reason: "no weight" });
      return jsonError(`Salsify has no shipping weight for ${product.partNumber}, so it can't be quoted. Use the Product quote tab to enter one by hand.`, 400);
    }
    if (product.weight > 150) {
      await audit(false, { found: true, reason: "over 150 lb" });
      return jsonError(`${product.partNumber} weighs ${product.weight} lb, over the 150 lb ground limit.`, 400);
    }
    const r = await runWalkthrough(s, { ...product, weight: product.weight }, body.runId);
    await audit(r.failed < r.quotes, { quotes: r.quotes, failed: r.failed, comparedToRun: r.runId, mode: s.mode });
    return NextResponse.json({ walkthrough: r.walkthrough });
  } catch (err) {
    await audit(false, { error: errorMessage(err) });
    return jsonError(errorMessage(err), 502);
  }
}
