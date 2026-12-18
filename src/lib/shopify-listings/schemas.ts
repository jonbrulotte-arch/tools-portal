import { z } from "zod";
import type { ListingChangeStatus, ListingAction, Prisma } from "@prisma/client";
import { normSku } from "@/lib/shopify-listings/classify";

const schedule = z.object({
  enabled: z.boolean(),
  frequency: z.enum(["daily", "weekly"]),
  weekday: z.number().int().min(0).max(6),
  hour: z.number().int().min(0).max(23),
  timezone: z.string().min(1).max(64),
});

const notifyAddresses = {
  to: z.array(z.string().trim().toLowerCase().email("Enter valid email addresses")).max(10, "At most 10 recipients"),
  replyTo: z.union([z.literal(""), z.string().trim().toLowerCase().email("Enter a valid reply-to address")]),
};

export const listingsSettingsSchema = z.object({
  schedule,
  salsify: z.object({
    orgId: z.string().max(100),
    listId: z.string().max(200),
    keyUserId: z.string().max(100).nullable(),
    property: z.string().min(1, "The Salsify property is required").max(200),
    discontinuedValue: z.string().min(1, "The Discontinued value is required").max(200),
    hideOnDelete: z.boolean(),
    hideProperty: z.string().max(200),
    hideValue: z.string().max(200),
    parentIdProperty: z.string().max(200),
    parentSuffix: z.string().max(20),
  }).refine((v) => !v.hideOnDelete || (v.hideProperty.trim() && v.hideValue.trim()), { message: "Enter the Salsify property and value to set when a product is deleted", path: ["hideProperty"] }),
  notify: z
    .object({ enabled: z.boolean(), zeroPrice: z.boolean().default(true), ...notifyAddresses })
    .refine((v) => !(v.enabled || v.zeroPrice) || v.to.length > 0, { message: "Add at least one recipient", path: ["to"] }),
});

/** A test of the held-products or $0.00-price email, to the addresses on the form. */
export const notifyTestSchema = z.object({ kind: z.enum(["held", "zeroPrice"]).default("held"), ...notifyAddresses }).refine((v) => v.to.length > 0, { message: "Add at least one recipient", path: ["to"] });

export const runStartSchema = z.object({
  /** One store, or every enabled store when left out. */
  storeId: z.string().max(100).optional(),
  mode: z.enum(["PREVIEW", "LIVE"]),
});

export const exclusionsAddSchema = z.object({
  /** One SKU per line, or separated by commas or tabs (pasted from a spreadsheet). */
  skus: z.string().min(1, "Enter at least one SKU").max(200_000),
  note: z.string().max(300).optional(),
});
export const exclusionsDeleteSchema = z.object({ ids: z.array(z.string().max(100)).min(1).max(5000) });

/** SKUs from pasted text or a CSV: split on new lines, commas, semicolons and tabs; skips a "SKU" header. */
export function parseSkus(text: string): string[] {
  const seen = new Set<string>();
  for (const raw of text.split(/[\r\n,;\t]+/)) {
    const s = normSku(raw.replace(/^"|"$/g, ""));
    if (!s || s === "SKU" || s === "PART NUMBER" || s.length > 100) continue;
    seen.add(s);
  }
  return [...seen];
}

const ACTIONS: ListingAction[] = ["PUBLISH", "DELETE", "DRAFT"];
const STATUSES: ListingChangeStatus[] = ["DONE", "PREVIEW", "FAILED", "HELD_CAP", "SKIPPED_EXCLUDED", "ZERO_PRICE"];

/** The Log's filters, from the query string. */
export function changeFilter(q: URLSearchParams): Prisma.ListingChangeWhereInput {
  const where: Prisma.ListingChangeWhereInput = {};
  const store = q.get("store");
  if (store) where.storeId = store;
  const run = q.get("run");
  if (run) where.runId = run;
  const action = q.get("action") as ListingAction | null;
  if (action && ACTIONS.includes(action)) where.action = action;
  const status = q.get("status") as ListingChangeStatus | null;
  if (status && STATUSES.includes(status)) where.status = status;
  const from = q.get("from"), to = q.get("to");
  if (from || to) where.createdAt = { ...(from ? { gte: new Date(`${from}T00:00:00Z`) } : {}), ...(to ? { lt: new Date(new Date(`${to}T00:00:00Z`).getTime() + 86_400_000) } : {}) };
  const search = q.get("q")?.trim();
  if (search) where.OR = [{ title: { contains: search, mode: "insensitive" } }, { skus: { has: normSku(search) } }, { skus: { has: search } }, { productId: { endsWith: search } }];
  return where;
}
