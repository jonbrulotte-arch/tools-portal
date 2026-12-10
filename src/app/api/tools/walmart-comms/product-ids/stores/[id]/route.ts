import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { jsonError, parseBody } from "@/lib/api";
import { encrypt } from "@/lib/crypto";
import { logAudit } from "@/lib/audit";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { productIdStoreUpdateSchema, publicProductIdStore } from "@/lib/walmart-comms/product-ids/stores";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const body = await parseBody(req, productIdStoreUpdateSchema);
  if (body instanceof NextResponse) return body;
  const store = await prisma.productIdStore.findUnique({ where: { id } });
  if (!store) return jsonError("Store not found", 404);
  if (body.mode === "LIVE" && store.mode !== "LIVE" && !body.confirmLive) return jsonError("Confirm switching to Live: the sync will then write to Salsify.");
  if (body.prefix && body.prefix.toLowerCase() !== store.prefix.toLowerCase() && (await prisma.productIdStore.findFirst({ where: { id: { not: id }, prefix: { equals: body.prefix, mode: "insensitive" } } }))) return jsonError(`Another store already uses the prefix ${body.prefix}.`, 409);

  const authType = body.authType ?? store.authType;
  const switching = authType !== store.authType;
  const creds =
    authType === "ACCESS_TOKEN"
      ? { encAccessToken: body.accessToken ? encrypt(body.accessToken) : switching ? null : store.encAccessToken, clientId: null, encClientSecret: null, encCachedToken: null, cachedTokenExpiresAt: null }
      : {
          encAccessToken: null,
          clientId: body.clientId || store.clientId,
          encClientSecret: body.clientSecret ? encrypt(body.clientSecret) : switching ? null : store.encClientSecret,
          ...(body.clientSecret || (body.clientId && body.clientId !== store.clientId) || switching ? { encCachedToken: null, cachedTokenExpiresAt: null } : {}),
        };
  if (authType === "ACCESS_TOKEN" && !creds.encAccessToken) return jsonError("Admin API access token is required");
  if (authType === "CLIENT_CREDENTIALS" && (!creds.clientId || !creds.encClientSecret)) return jsonError("Client ID and client secret are required");

  const prefixChanged = !!body.prefix && body.prefix !== store.prefix;
  const updated = await prisma.$transaction(async (tx) => {
    // a new prefix means every record needs the new value: forget what the last runs wrote
    if (prefixChanged) await tx.productIdSync.deleteMany({ where: { storeId: id } });
    return tx.productIdStore.update({ where: { id }, data: { name: body.name, prefix: body.prefix, apiVersion: body.apiVersion, enabled: body.enabled, mode: body.mode, authType, ...creds } });
  });
  const changed = (["name", "prefix", "enabled", "mode", "apiVersion"] as const).filter((k) => body[k] !== undefined && body[k] !== store[k]);
  await logAudit({
    action: body.mode && body.mode !== store.mode ? `walmart_comms.product_ids.store_${body.mode === "LIVE" ? "live" : "preview"}` : "walmart_comms.product_ids.store_updated",
    category: "SETTINGS",
    actorId: actor.id,
    actorEmail: actor.email,
    targetType: "ProductIdStore",
    targetId: id,
    metadata: { name: updated.name, shopDomain: store.shopDomain, changed, before: Object.fromEntries(changed.map((k) => [k, store[k]])), after: Object.fromEntries(changed.map((k) => [k, updated[k]])), credentialsChanged: !!(body.accessToken || body.clientSecret || switching) },
  });
  return NextResponse.json({ ok: true, store: publicProductIdStore(updated) });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: WALMART_COMMS_TOOL, permission: WALMART_COMMS_SETTINGS });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const store = await prisma.productIdStore.findUnique({ where: { id }, include: { _count: { select: { changes: { where: { status: "DONE" } } } } } });
  if (!store) return jsonError("Store not found", 404);
  if (store._count.changes > 0) return jsonError(`This store has written ${store._count.changes.toLocaleString()} records to Salsify. Turn it off instead, so its log is kept.`);
  await prisma.productIdStore.delete({ where: { id } });
  await logAudit({ action: "walmart_comms.product_ids.store_deleted", category: "SETTINGS", actorId: actor.id, actorEmail: actor.email, targetType: "ProductIdStore", targetId: id, metadata: { name: store.name, shopDomain: store.shopDomain, prefix: store.prefix } });
  return NextResponse.json({ ok: true });
}
