import { z } from "zod";
import type { ListingStore } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEFAULT_API_VERSION, type ShopifyConnection } from "@/lib/shopify/client";
import { idPrefixSchema } from "@/lib/shopify-listings/product-ids/schemas";

// The Listing Manager's own stores: credentials are kept here, separate from any other tool's.

/** A store as the Shopify client needs it; a refreshed client-credentials token is saved back to this tool's table. */
export function connectionFor(store: ListingStore): ShopifyConnection {
  return {
    ...store,
    saveToken: (encCachedToken, cachedTokenExpiresAt) => prisma.listingStore.update({ where: { id: store.id }, data: { encCachedToken, cachedTokenExpiresAt } }),
  };
}

/** Store fields safe to send to the browser (never secrets). */
export function publicListingStore(s: ListingStore) {
  return {
    id: s.id,
    name: s.name,
    shopDomain: s.shopDomain,
    authType: s.authType,
    clientId: s.clientId,
    hasAccessToken: !!s.encAccessToken,
    hasClientSecret: !!s.encClientSecret,
    apiVersion: s.apiVersion,
    enabled: s.enabled,
    mode: s.mode,
    channelIds: s.channelIds,
    channelNames: s.channelNames,
    maxDeletesPerRun: s.maxDeletesPerRun,
    idPrefix: s.idPrefix,
    idSyncEnabled: s.idSyncEnabled,
    idSyncMode: s.idSyncMode,
  };
}
export type PublicListingStore = ReturnType<typeof publicListingStore>;

const channels = z
  .array(z.object({ id: z.string().regex(/^gid:\/\/shopify\/Publication\/\d+$/, "Not a Shopify sales channel ID"), name: z.string().max(120) }))
  .max(50);

export const listingStoreCreateSchema = z.object({
  name: z.string().min(1, "Name is required").max(80),
  shopDomain: z.string().min(1, "Shop domain is required").max(255),
  authType: z.enum(["ACCESS_TOKEN", "CLIENT_CREDENTIALS"]),
  accessToken: z.string().max(500).optional(),
  clientId: z.string().max(200).optional(),
  clientSecret: z.string().max(500).optional(),
  apiVersion: z.string().regex(/^\d{4}-\d{2}$/, "API version looks like 2026-10").default(DEFAULT_API_VERSION),
  enabled: z.boolean().default(true),
  maxDeletesPerRun: z.number().int().min(0).max(1000).default(25),
});

/**
 * Editing a store: credentials are only replaced when sent; switching to Live needs `confirmLive`. The Product ID
 * Sync fields: its prefix (null clears it), on/off and its own mode (Live needs `confirmIdLive`).
 */
export const listingStoreUpdateSchema = listingStoreCreateSchema.partial().extend({
  mode: z.enum(["PREVIEW", "LIVE"]).optional(),
  confirmLive: z.boolean().optional(),
  channels: channels.optional(),
  idPrefix: idPrefixSchema.nullable().optional(),
  idSyncEnabled: z.boolean().optional(),
  idSyncMode: z.enum(["PREVIEW", "LIVE"]).optional(),
  confirmIdLive: z.boolean().optional(),
});
