import { z } from "zod";
import { TIMEZONE_IDS } from "@/lib/timezone";
import { WALMART_EVENT_KEYS, WALMART_EVENT_TYPES } from "@/lib/walmart-comms/types";

const emailAddress = z.string().trim().toLowerCase().email("Enter valid email addresses");
const recipients = z.array(emailAddress).max(10, "At most 10 recipients per list");
const hour = z.coerce.number().int().min(0).max(23);

const typeSetting = z.object({ delivery: z.enum(["off", "immediate", "digest"]), to: recipients });

export const walmartSettingsSchema = z
  .object({
    api: z.object({
      // blank keeps the saved (encrypted) value
      clientId: z.string().trim().max(200).optional(),
      clientSecret: z.string().max(500).optional(),
    }),
    graph: z.object({
      tenantId: z.string().trim().max(100).optional(),
      clientId: z.string().trim().max(100).optional(),
      clientSecret: z.string().max(500).optional(),
      senderAddress: z.union([z.literal(""), emailAddress]),
      senderName: z.string().trim().max(100),
      /** Forget the tool's own sender and use the platform's email. */
      clear: z.boolean().optional(),
    }),
    schedule: z.object({
      enabled: z.boolean(),
      intervalMinutes: z.union([z.literal(5), z.literal(15), z.literal(30), z.literal(60)]),
      digestHour: hour,
      dailyHour: hour,
      weeklyDay: z.coerce.number().int().min(0).max(6),
      timezone: z.enum(TIMEZONE_IDS),
    }),
    defaultTo: recipients,
    types: z.object(Object.fromEntries(WALMART_EVENT_KEYS.map((k) => [k, typeSetting])) as Record<(typeof WALMART_EVENT_KEYS)[number], typeof typeSetting>),
    thresholds: z.object({
      notAckHours: z.coerce.number().int().min(1, "At least 1 hour").max(96, "At most 96 hours"),
      buyBoxMinWinRate: z.coerce.number().min(1).max(100),
    }),
    alerts: z.object({ enabled: z.boolean(), to: recipients }).refine((v) => !v.enabled || v.to.length > 0, { message: "Add at least one alert recipient", path: ["to"] }),
    retentionDays: z.coerce.number().int().min(7).max(3650),
  })
  .superRefine((s, ctx) => {
    const missing: string[] = [];
    for (const t of WALMART_EVENT_TYPES) {
      const v = s.types[t.key];
      if (!(t.deliveries as readonly string[]).includes(v.delivery)) ctx.addIssue({ code: "custom", path: ["types", t.key, "delivery"], message: `${t.label} can't be sent that way` });
      if (v.delivery !== "off" && !v.to.length) missing.push(t.label);
    }
    // Nothing is emailed until automatic checks are on, so keys and tests can be set up first.
    if (s.schedule.enabled && !s.defaultTo.length && missing.length)
      ctx.addIssue({ code: "custom", path: [], message: `Before turning on automatic checks, add default recipients (or recipients for: ${missing.join(", ")}), or turn those types off.` });
  });

export type WalmartSettingsInput = z.infer<typeof walmartSettingsSchema>;

/** A sample email of one type (or the failure alert) to the addresses on the form. */
export const walmartSampleSchema = z.object({ type: z.enum([...WALMART_EVENT_KEYS, "ALERT"]), to: z.array(emailAddress).min(1, "Add at least one recipient").max(10) });

// Filters shared by the Events tab and its CSV export.
export type EventQuery = { type?: string; status?: string; q?: string; from?: string; to?: string; page?: string; event?: string };

/** Settings → look up an order: a purchase order or customer order number. */
export const orderLookupSchema = z.object({ id: z.string().trim().regex(/^\d{1,20}$/, "Enter the order number (digits only)") });
