import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { encrypt } from "@/lib/crypto";
import { logAudit } from "@/lib/audit";
import { normalizeShopDomain } from "@/lib/shopify/client";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { productIdStoreCreateSchema, publicProductIdStore } from "@/lib/walmart-comms/product-ids/stores";

export async function POST(req: Request) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, productIdStoreCreateSchema);
  if (body instanceof NextResponse) return body;
  let shopDomain: string;
  try {
    shopDomain = normalizeShopDomain(body.shopDomain);
  } catch (err) {
    return jsonError(errorMessage(err));
  }
  if (await prisma.productIdStore.findUnique({ where: { shopDomain } })) return jsonError("That store is already connected to Product ID Sync.", 409);
  if (await prisma.productIdStore.findFirst({ where: { prefix: { equals: body.prefix, mode: "insensitive" } } })) return jsonError(`Another store already uses the prefix ${body.prefix}.`, 409);
  if (body.authType === "ACCESS_TOKEN" && !body.accessToken) return jsonError("Admin API access token is required");
  if (body.authType === "CLIENT_CREDENTIALS" && (!body.clientId || !body.clientSecret)) return jsonError("Client ID and client secret are required");
  const store = await prisma.productIdStore.create({
    data: {
      name: body.name,
      shopDomain,
      prefix: body.prefix,
      authType: body.authType,
      apiVersion: body.apiVersion,
      enabled: body.enabled,
      mode: "PREVIEW",
      encAccessToken: body.authType === "ACCESS_TOKEN" ? encrypt(body.accessToken!) : null,
      clientId: body.authType === "CLIENT_CREDENTIALS" ? body.clientId : null,
      encClientSecret: body.authType === "CLIENT_CREDENTIALS" ? encrypt(body.clientSecret!) : null,
    },
  });
  await logAudit({ action: "walmart_comms.product_ids.store_added", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, targetType: "ProductIdStore", targetId: store.id, metadata: { name: store.name, shopDomain, prefix: store.prefix, authType: store.authType } });
  return NextResponse.json({ ok: true, store: publicProductIdStore(store) });
}
