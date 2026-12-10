import { z } from "zod";
import { TIMEZONE_IDS } from "@/lib/timezone";

/** SKU Clean Up settings. Switching to Live needs `confirmLive`. */
export const cleanupSettingsSchema = z.object({
  property: z.string().trim().min(1, "The Salsify property is required").max(200),
  discontinuedValue: z.string().trim().min(1, "The Discontinued value is required").max(200),
  mode: z.enum(["REVIEW", "LIVE"]),
  confirmLive: z.boolean().optional(),
  maxPerRun: z.coerce.number().int().min(1, "The Live limit is at least 1").max(1000, "The Live limit is at most 1,000"),
  schedule: z.object({
    enabled: z.boolean(),
    frequency: z.enum(["daily", "weekly"]),
    weekday: z.coerce.number().int().min(0).max(6),
    hour: z.coerce.number().int().min(0).max(23),
    timezone: z.enum(TIMEZONE_IDS),
  }),
});

/** Retire found SKUs of a run: the ones listed, or all. Needs `confirm`. */
export const retireSchema = z
  .object({
    skus: z.array(z.string().trim().min(1).max(200)).max(1000).optional(),
    all: z.boolean().optional(),
    confirm: z.literal(true, { message: "Confirm retiring: it removes the listings from Walmart." }),
  })
  .refine((b) => b.all || (b.skus && b.skus.length), "Choose the SKUs to retire.");
