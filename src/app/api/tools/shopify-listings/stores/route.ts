import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { encrypt } from "@/lib/crypto";
import { logAudit } from "@/lib/audit";
import { normalizeShopDomain } from "@/lib/shopify/client";
import { LISTINGS_SETTINGS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { connectionFor, listingStoreCreateSchema, publicListingStore } from "@/lib/shopify-listings/stores";
import { defaultChannels, fetchChannels } from "@/lib/shopify-listings/shopify";

export async function POST(req: Request) {
  const actor = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_SETTINGS_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const body = await parseBody(req, listingStoreCreateSchema);
  if (body instanceof NextResponse) return body;
  let shopDomain: string;
  try {
    shopDomain = normalizeShopDomain(body.shopDomain);
  } catch (err) {
    return jsonError(errorMessage(err));
  }
  if (await prisma.listingStore.findUnique({ where: { shopDomain } })) return jsonError("That store is already connected to this tool.", 409);
  if (body.authType === "ACCESS_TOKEN" && !body.accessToken) return jsonError("Admin API access token is required");
  if (body.authType === "CLIENT_CREDENTIALS" && (!body.clientId || !body.clientSecret)) return jsonError("Client ID and client secret are required");

  let store = await prisma.listingStore.create({
    data: {
      name: body.name,
      shopDomain,
      authType: body.authType,
      apiVersion: body.apiVersion,
      enabled: body.enabled,
      maxDeletesPerRun: body.maxDeletesPerRun,
      mode: "PREVIEW",
      encAccessToken: body.authType === "ACCESS_TOKEN" ? encrypt(body.accessToken!) : null,
      clientId: body.authType === "CLIENT_CREDENTIALS" ? body.clientId : null,
      encClientSecret: body.authType === "CLIENT_CREDENTIALS" ? encrypt(body.clientSecret!) : null,
    },
  });
  // start with the four usual sales channels when the store can already be read (Settings can change them)
  let channelNote: string | null = null;
  try {
    const picked = defaultChannels(await fetchChannels(connectionFor(store)));
    store = await prisma.listingStore.update({ where: { id: store.id }, data: { channelIds: picked.map((c) => c.id), channelNames: picked.map((c) => c.name) } });
  } catch (err) {
    channelNote = `Saved, but the sales channels couldn't be read yet: ${errorMessage(err)}`;
  }
  await logAudit({ action: "shopify_listings.store_added", category: "SHOPIFY", actorId: actor.id, actorEmail: actor.email, targetType: "ListingStore", targetId: store.id, metadata: { name: store.name, shopDomain, authType: store.authType, channels: store.channelNames } });
  return NextResponse.json({ ok: true, store: publicListingStore(store), note: channelNote });
}
