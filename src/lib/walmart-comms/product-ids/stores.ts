import { z } from "zod";
import type { ProductIdStore } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEFAULT_API_VERSION, type ShopifyConnection } from "@/lib/shopify/client";
import { TIMEZONE_IDS } from "@/lib/timezone";

// Product ID Sync's own Shopify stores: credentials are kept here, separate from any other tool's.

/** A store as the Shopify client needs it; a refreshed client-credentials token is saved back to this table. */
export function productIdConnection(store: ProductIdStore): ShopifyConnection {
  return {
    ...store,
    saveToken: (encCachedToken, cachedTokenExpiresAt) => prisma.productIdStore.update({ where: { id: store.id }, data: { encCachedToken, cachedTokenExpiresAt } }),
  };
}

/** Store fields safe to send to the browser (never secrets). */
export function publicProductIdStore(s: ProductIdStore) {
  return { id: s.id, name: s.name, shopDomain: s.shopDomain, authType: s.authType, clientId: s.clientId, hasAccessToken: !!s.encAccessToken, hasClientSecret: !!s.encClientSecret, apiVersion: s.apiVersion, enabled: s.enabled, prefix: s.prefix, mode: s.mode };
}
export type PublicProductIdStore = ReturnType<typeof publicProductIdStore>;

const prefix = z
  .string()
  .trim()
  .min(1, "Prefix is required")
  .max(100)
  .refine((v) => !v.includes("|"), "The prefix can't contain |");

export const productIdStoreCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  shopDomain: z.string().trim().min(1, "Shop domain is required").max(255),
  prefix,
  authType: z.enum(["ACCESS_TOKEN", "CLIENT_CREDENTIALS"]),
  accessToken: z.string().max(500).optional(),
  clientId: z.string().trim().max(200).optional(),
  clientSecret: z.string().max(500).optional(),
  apiVersion: z.string().regex(/^\d{4}-\d{2}$/, "API version looks like 2026-10").default(DEFAULT_API_VERSION),
  enabled: z.boolean().default(true),
});

/** Editing a store: credentials are only replaced when sent; switching to Live needs `confirmLive`. */
export const productIdStoreUpdateSchema = productIdStoreCreateSchema.omit({ shopDomain: true }).partial().extend({
  mode: z.enum(["PREVIEW", "LIVE"]).optional(),
  confirmLive: z.boolean().optional(),
});

const text = (max: number) => z.string().trim().max(max);
export const productIdSettingsSchema = z.object({
  salsify: z.object({
    orgId: text(100),
    keyUserId: z.string().max(100).nullable(),
    property: text(200).min(1, "The Salsify property is required"),
    parentIdProperty: text(200),
    parentSuffix: text(20),
  }),
  schedule: z.object({
    enabled: z.boolean(),
    frequency: z.enum(["daily", "weekly"]),
    weekday: z.coerce.number().int().min(0).max(6),
    hour: z.coerce.number().int().min(0).max(23),
    timezone: z.enum(TIMEZONE_IDS),
  }),
});

/** Sync now: one store or every enabled one; preview or live; every record or only new and changed. */
export const productIdRunSchema = z.object({ storeId: z.string().max(100).optional(), mode: z.enum(["PREVIEW", "LIVE"]).optional(), full: z.boolean().optional() });
