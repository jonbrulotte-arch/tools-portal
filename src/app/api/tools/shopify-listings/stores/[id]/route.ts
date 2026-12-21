import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { jsonError, parseBody } from "@/lib/api";
import { encrypt } from "@/lib/crypto";
import { logAudit } from "@/lib/audit";
import { LISTINGS_SETTINGS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { listingStoreUpdateSchema, publicListingStore } from "@/lib/shopify-listings/stores";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_SETTINGS_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const body = await parseBody(req, listingStoreUpdateSchema);
  if (body instanceof NextResponse) return body;
  const store = await prisma.listingStore.findUnique({ where: { id } });
  if (!store) return jsonError("Store not found", 404);
  if (body.mode === "LIVE" && store.mode !== "LIVE" && !body.confirmLive) return jsonError("Confirm switching to Live: the tool will then change products on this store.");
  if (body.idSyncMode === "LIVE" && store.idSyncMode !== "LIVE" && !body.confirmIdLive) return jsonError("Confirm switching Product ID Sync to Live: it will then write to Salsify.");
  // Product ID Sync: a prefix unique across stores (any case); no prefix, no sync
  const idPrefix = body.idPrefix === undefined ? store.idPrefix : body.idPrefix;
  if (idPrefix && idPrefix.toLowerCase() !== store.idPrefix?.toLowerCase() && (await prisma.listingStore.findFirst({ where: { id: { not: id }, idPrefix: { equals: idPrefix, mode: "insensitive" } } }))) return jsonError(`Another store already uses the prefix ${idPrefix}.`, 409);
  if (body.idSyncEnabled && !idPrefix) return jsonError("Set the store's ID prefix before turning Product ID Sync on.");
  const idSyncEnabled = idPrefix ? (body.idSyncEnabled ?? store.idSyncEnabled) : false;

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

  const updated = await prisma.$transaction(async (tx) => {
    // a new ID prefix means every record needs the new value: forget what the last syncs wrote
    if (idPrefix !== store.idPrefix) await tx.productIdSync.deleteMany({ where: { storeId: id } });
    return tx.listingStore.update({
      where: { id },
      data: {
        name: body.name,
        apiVersion: body.apiVersion,
        enabled: body.enabled,
        mode: body.mode,
        maxDeletesPerRun: body.maxDeletesPerRun,
        authType,
        ...creds,
        ...(body.channels ? { channelIds: body.channels.map((c) => c.id), channelNames: body.channels.map((c) => c.name) } : {}),
        idPrefix,
        idSyncEnabled,
        idSyncMode: body.idSyncMode,
      },
    });
  });
  const changed = (["name", "enabled", "mode", "maxDeletesPerRun", "apiVersion", "idPrefix", "idSyncEnabled", "idSyncMode"] as const).filter((k) => updated[k] !== store[k]);
  await logAudit({
    action:
      body.mode && body.mode !== store.mode
        ? `shopify_listings.store_${body.mode === "LIVE" ? "live" : "preview"}`
        : body.idSyncMode && body.idSyncMode !== store.idSyncMode
          ? `shopify_listings.product_ids.store_${body.idSyncMode === "LIVE" ? "live" : "preview"}`
          : "shopify_listings.store_updated",
    category: "SHOPIFY",
    actorId: actor.id,
    actorEmail: actor.email,
    targetType: "ListingStore",
    targetId: id,
    metadata: {
      name: updated.name,
      shopDomain: store.shopDomain,
      changed,
      before: Object.fromEntries(changed.map((k) => [k, store[k]])),
      after: Object.fromEntries(changed.map((k) => [k, updated[k]])),
      ...(body.channels ? { channelsBefore: store.channelNames, channelsAfter: updated.channelNames } : {}),
      credentialsChanged: !!(body.accessToken || body.clientSecret || switching),
    },
  });
  return NextResponse.json({ ok: true, store: publicListingStore(updated) });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_SETTINGS_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const store = await prisma.listingStore.findUnique({ where: { id }, include: { _count: { select: { changes: true, idChanges: { where: { status: "DONE" } } } } } });
  if (!store) return jsonError("Store not found", 404);
  if (store._count.changes > 0) return jsonError(`This store has ${store._count.changes.toLocaleString()} entries in the log. Turn it off instead, so the log is kept.`);
  if (store._count.idChanges > 0) return jsonError(`Product ID Sync has written ${store._count.idChanges.toLocaleString()} records to Salsify for this store. Turn it off instead, so its log is kept.`);
  await prisma.listingStore.delete({ where: { id } });
  await logAudit({ action: "shopify_listings.store_deleted", category: "SHOPIFY", actorId: actor.id, actorEmail: actor.email, targetType: "ListingStore", targetId: id, metadata: { name: store.name, shopDomain: store.shopDomain } });
  return NextResponse.json({ ok: true });
}
