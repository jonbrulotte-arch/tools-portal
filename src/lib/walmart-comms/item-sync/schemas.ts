import { z } from "zod";
import { TIMEZONE_IDS } from "@/lib/timezone";

const property = (label: string) => z.string().trim().min(1, `The ${label} property is required`).max(200);

/** Item ID Sync settings. Switching to Live needs `confirmLive`. */
export const itemSyncSettingsSchema = z.object({
  orgId: z.string().trim().max(200),
  keyUserId: z.string().max(100).nullable(),
  properties: z.object({ itemId: property("Item ID"), itemName: property("Item Name"), status: property("Status"), category: property("Category") }),
  reportVersion: z
    .string()
    .trim()
    .regex(/^v\d{1,2}$/, "The report version looks like v6"),
  mode: z.enum(["PREVIEW", "LIVE"]),
  confirmLive: z.boolean().optional(),
  schedule: z.object({
    enabled: z.boolean(),
    frequency: z.enum(["daily", "weekly"]),
    weekday: z.coerce.number().int().min(0).max(6),
    hour: z.coerce.number().int().min(0).max(23),
    timezone: z.enum(TIMEZONE_IDS),
  }),
});

/** Run now (from Walmart's report): every product or only new and changed ones. */
export const itemSyncRunSchema = z.object({ full: z.boolean().optional() });

/** Largest upload accepted (a CSV or a zip holding it). */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
