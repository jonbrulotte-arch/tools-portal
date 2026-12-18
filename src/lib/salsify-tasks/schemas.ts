import { z } from "zod";
import type { Prisma, TranslationChangeStatus, TranslationReason } from "@prisma/client";
import { TIMEZONE_IDS } from "@/lib/timezone";

const name = (what: string) => z.string().trim().min(1, `${what} is required`).max(200);
const locale = z
  .string()
  .trim()
  .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "Enter a locale like fr-CA");

const language = z.object({
  name: name("The language name"),
  locale,
  google: z
    .string()
    .trim()
    .regex(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/, "Enter Google's language code, like fr"),
});

/** The tool's settings, as saved from the Settings tab. */
export const salsifyTasksSettingsSchema = z.object({
  salsify: z.object({
    orgId: z.string().trim().max(100),
    keyUserId: z.string().max(100).nullable(),
    statusProperty: name("The status property"),
    excludeValue: name("The value to leave out"),
    languageProperty: name("The language property"),
  }),
  translations: z
    .object({
      properties: z.array(z.string().trim().min(1).max(200)).min(1, "Add at least one property").max(40),
      sourceLocale: locale,
      languages: z.array(language).min(1, "Add at least one language").max(10),
      schedule: z.object({
        enabled: z.boolean(),
        frequency: z.enum(["daily", "weekly"]),
        weekday: z.coerce.number().int().min(0).max(6),
        hour: z.coerce.number().int().min(0).max(23),
        timezone: z.enum(TIMEZONE_IDS),
      }),
    })
    .superRefine((t, ctx) => {
      const props = t.properties.map((p) => p.toLowerCase());
      if (new Set(props).size !== props.length) ctx.addIssue({ code: "custom", message: "A property is listed twice", path: ["properties"] });
      const locales = t.languages.map((l) => l.locale.toLowerCase());
      if (new Set(locales).size !== locales.length) ctx.addIssue({ code: "custom", message: "Two languages have the same locale", path: ["languages"] });
      if (locales.includes(t.sourceLocale.toLowerCase())) ctx.addIssue({ code: "custom", message: "A language can't use the source locale", path: ["languages"] });
      const names = t.languages.map((l) => l.name.toLowerCase());
      if (new Set(names).size !== names.length) ctx.addIssue({ code: "custom", message: "Two languages have the same name", path: ["languages"] });
    }),
});

/** Test translation: one product, nothing written. */
export const translationTestSchema = z.object({ productId: z.string().trim().min(1, "Enter a SKU").max(200), all: z.boolean().optional() });

const REASONS: TranslationReason[] = ["MISSING", "ENGLISH_CHANGED", "LANGUAGES_SET"];
const STATUSES: TranslationChangeStatus[] = ["DONE", "FAILED"];

/** The Log's filters, from the query string. */
export function translationChangeFilter(q: URLSearchParams): Prisma.SalsifyTranslationChangeWhereInput {
  const where: Prisma.SalsifyTranslationChangeWhereInput = {};
  const run = q.get("run");
  if (run) where.runId = run;
  const property = q.get("property");
  if (property) where.property = property;
  const loc = q.get("locale");
  if (loc) where.locale = loc;
  const reason = q.get("reason") as TranslationReason | null;
  if (reason && REASONS.includes(reason)) where.reason = reason;
  const status = q.get("status") as TranslationChangeStatus | null;
  if (status && STATUSES.includes(status)) where.status = status;
  const from = q.get("from"),
    to = q.get("to");
  if (from || to) where.createdAt = { ...(from ? { gte: new Date(`${from}T00:00:00Z`) } : {}), ...(to ? { lt: new Date(new Date(`${to}T00:00:00Z`).getTime() + 86_400_000) } : {}) };
  const search = q.get("q")?.trim();
  if (search) where.productId = { contains: search, mode: "insensitive" };
  return where;
}
