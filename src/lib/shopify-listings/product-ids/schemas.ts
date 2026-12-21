import { z } from "zod";
import { TIMEZONE_IDS } from "@/lib/timezone";

/** Product ID Sync's own settings: the Salsify property and the schedule (the rest is the Listing Manager's). */
export const productIdSettingsSchema = z.object({
  property: z.string().trim().min(1, "The Salsify property is required").max(200),
  schedule: z.object({
    enabled: z.boolean(),
    frequency: z.enum(["daily", "weekly"]),
    weekday: z.coerce.number().int().min(0).max(6),
    hour: z.coerce.number().int().min(0).max(23),
    timezone: z.enum(TIMEZONE_IDS),
  }),
});

/** Sync now: one store or every store with the sync on; preview or live; every record or only new and changed. */
export const productIdRunSchema = z.object({ storeId: z.string().max(100).optional(), mode: z.enum(["PREVIEW", "LIVE"]).optional(), full: z.boolean().optional() });

/** A store's ID prefix: written before the ID, e.g. "SpyderProducts.com|8123456789". */
export const idPrefixSchema = z
  .string()
  .trim()
  .min(1, "Prefix is required")
  .max(100)
  .refine((v) => !v.includes("|"), "The prefix can't contain |");
