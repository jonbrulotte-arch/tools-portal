import { createHash } from "node:crypto";
import { plainValue } from "@/lib/salsify";
import type { SalsifyTasksSettings, TranslationLanguage } from "@/lib/settings";

// The Translations rules, kept pure so they can be tested without Salsify or Google. For each product: which
// languages it asks for (its Translation Language), and for each property × language whether to translate,
// record the existing translation as current (baseline), or leave it.

/** A property's value in one locale: one text, or a list (multi-valued properties). */
export type LocaleValue = string | string[];
/** A localized property's values by locale, e.g. { "en-US": "Red", "fr-CA": "Rouge" }. */
export type Localized = Record<string, LocaleValue>;

const ALL_WORDS = new Set(["both", "all", "all languages"]);

/** A Salsify value as text or a list of texts (null when blank). */
function asLocaleValue(v: unknown): LocaleValue | null {
  if (v == null) return null;
  if (Array.isArray(v)) {
    const items = v.map((x) => plainValue(x) ?? "").map((x) => x.trim());
    return items.some(Boolean) ? items : null;
  }
  const s = plainValue(v)?.trim();
  return s ? s : null;
}

/** An object keyed by locale ("en-US", "fr-CA"), as Salsify returns a localized property. */
const isLocaleObject = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  return keys.length > 0 && keys.every((k) => /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})+$/.test(k));
};

/**
 * A property's values by locale. A localized property comes back from Salsify as an object keyed by locale; a
 * plain (not localized) value is taken as the source locale's, as the old script did.
 */
export function localizedValues(v: unknown, sourceLocale: string): Localized {
  const out: Localized = {};
  if (isLocaleObject(v)) {
    for (const [loc, raw] of Object.entries(v)) {
      const val = asLocaleValue(raw);
      if (val != null) out[loc] = val;
    }
    return out;
  }
  const val = asLocaleValue(v);
  if (val != null) out[sourceLocale] = val;
  return out;
}

/** Whether a value is blank (nothing, or only empty texts). */
export function isBlank(v: LocaleValue | null | undefined): boolean {
  if (v == null) return true;
  return Array.isArray(v) ? v.every((x) => !x.trim()) : !v.trim();
}

/** A fingerprint of the English value, so a change to it is noticed (spacing at either end doesn't count). */
export function hashValue(v: LocaleValue): string {
  const norm = Array.isArray(v) ? v.map((x) => x.trim()) : v.trim();
  return createHash("sha256").update(JSON.stringify(norm)).digest("hex");
}

/**
 * The languages a product asks for, from its Translation Language value: a name ("French"), a list of names, a
 * comma-separated text, or a localized value. "Both" (or "All") means every configured language. A language can
 * also be named by its locale (fr-CA) or Google code (fr). Unknown names are returned separately.
 */
export function requestedLanguages(value: unknown, languages: TranslationLanguage[]): { languages: TranslationLanguage[]; unknown: string[]; blank: boolean } {
  const words: string[] = [];
  const collect = (v: unknown) => {
    if (v == null) return;
    if (Array.isArray(v)) return v.forEach(collect);
    if (isLocaleObject(v)) return Object.values(v).forEach(collect);
    const s = plainValue(v);
    if (s) words.push(...s.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean));
  };
  collect(value);
  const picked = new Map<string, TranslationLanguage>();
  const unknown: string[] = [];
  for (const w of words) {
    const key = w.toLowerCase();
    if (ALL_WORDS.has(key)) {
      for (const l of languages) picked.set(l.locale, l);
      continue;
    }
    const l = languages.find((x) => x.name.toLowerCase() === key || x.locale.toLowerCase() === key || x.google.toLowerCase() === key);
    if (l) picked.set(l.locale, l);
    else if (!unknown.includes(w)) unknown.push(w);
  }
  // in the configured order
  return { languages: languages.filter((l) => picked.has(l.locale)), unknown, blank: words.length === 0 };
}

export type PlanAction = "translate" | "baseline" | "skip";
export type PlanItem = {
  property: string;
  language: TranslationLanguage;
  action: PlanAction;
  /** Why it's translated. */
  reason: "MISSING" | "ENGLISH_CHANGED" | null;
  /** The English value. */
  source: LocaleValue;
  /** The language's value now. */
  before: LocaleValue | null;
  sourceHash: string;
};

export type ProductPlan = {
  languages: TranslationLanguage[];
  unknownLanguages: string[];
  items: PlanItem[];
  /** Each property's values by locale, as read (the PUT keeps the other locales). */
  values: Record<string, Localized>;
  /** The language property was blank: every configured language is added to it (when the product has English). */
  languagesAdded: boolean;
  /** The value to write to the language property when languagesAdded, e.g. ["French", "Spanish"]. */
  languageNames: string[];
};

export const stateKey = (property: string, locale: string) => `${property}\u0000${locale}`;

/**
 * What to do for one product. `states` holds the English fingerprint each language's value was last translated
 * from (or recorded at), keyed by stateKey(property, locale).
 *
 * For each property with an English value, and each language the product asks for:
 * - the language has no value → translate (MISSING);
 * - no fingerprint yet, but the language has a value → baseline: keep it, and remember the English it goes with;
 * - the English changed since → translate (ENGLISH_CHANGED), replacing the old translation;
 * - otherwise → skip.
 * A property with no English is left alone (a translation is never cleared).
 *
 * A blank language property means every configured language: the product gets them added (languagesAdded), unless
 * it has no English in any property yet, when it's left alone until it does.
 */
export function planProduct(
  record: Record<string, unknown>,
  opts: { properties: string[]; sourceLocale: string; languages: TranslationLanguage[]; languageProperty: string; states: Map<string, string> },
): ProductPlan {
  const req = requestedLanguages(record[opts.languageProperty], opts.languages);
  const values: Record<string, Localized> = {};
  const items: PlanItem[] = [];
  const none = { languages: [], unknownLanguages: req.unknown, items, values, languagesAdded: false, languageNames: [] };
  for (const property of opts.properties) values[property] = localizedValues(record[property], opts.sourceLocale);
  const hasEnglish = opts.properties.some((p) => !isBlank(values[p][opts.sourceLocale]));
  const languagesAdded = req.blank && hasEnglish && opts.languages.length > 0;
  const languages = languagesAdded ? opts.languages : req.languages;
  if (!languages.length || !hasEnglish) return none;
  for (const property of opts.properties) {
    const loc = values[property];
    const source = loc[opts.sourceLocale];
    if (source == null || isBlank(source)) continue;
    const sourceHash = hashValue(source);
    for (const language of languages) {
      const before = loc[language.locale] ?? null;
      const known = opts.states.get(stateKey(property, language.locale));
      let action: PlanAction;
      let reason: PlanItem["reason"] = null;
      if (isBlank(before)) {
        action = "translate";
        reason = "MISSING";
      } else if (known == null) {
        action = "baseline";
      } else if (known !== sourceHash) {
        action = "translate";
        reason = "ENGLISH_CHANGED";
      } else {
        action = "skip";
      }
      items.push({ property, language, action, reason, source, before, sourceHash });
    }
  }
  return { languages, unknownLanguages: req.unknown, items, values, languagesAdded, languageNames: languagesAdded ? languages.map((l) => l.name) : [] };
}

/** Text worth sending to the translator: has at least one letter (sizes like "12" or "3/4" stay as they are). */
const needsTranslation = (s: string) => /\p{L}/u.test(s);

/** Lines like "Warning | text" are translated part by part, so the " | " separator survives. */
const SEPARATOR = " | ";

async function translateText(text: string, translate: (s: string) => Promise<string>): Promise<string> {
  const trimmed = text.trim();
  if (!trimmed || !needsTranslation(trimmed)) return text;
  if (trimmed.includes(SEPARATOR)) {
    const parts = trimmed.split(SEPARATOR);
    const out: string[] = [];
    for (const p of parts) out.push(p.trim() && needsTranslation(p) ? (await translate(p.trim())).trim() : p.trim());
    return out.join(SEPARATOR);
  }
  return (await translate(trimmed)).trim();
}

/** Translates a value: a text, or a list item by item (same order and count). */
export async function translateValue(value: LocaleValue, translate: (s: string) => Promise<string>): Promise<LocaleValue> {
  if (!Array.isArray(value)) return translateText(value, translate);
  const out: string[] = [];
  for (const item of value) out.push(await translateText(item, translate));
  return out;
}

/**
 * The Salsify update for one product: each changed property's whole localized value, with the new translations
 * and every other locale (English included) as it was, so nothing is dropped.
 */
export function buildPayload(values: Record<string, Localized>, written: { property: string; locale: string; value: LocaleValue }[]): Record<string, Localized> {
  const out: Record<string, Localized> = {};
  for (const w of written) {
    out[w.property] ??= { ...(values[w.property] ?? {}) };
    out[w.property][w.locale] = w.value;
  }
  return out;
}

/** A value as one line of text (the Log and the export). */
export function valueText(v: unknown): string {
  if (v == null) return "";
  if (Array.isArray(v)) return v.map((x) => String(x)).join("\n");
  return String(v);
}

const quote = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/** The products a run reads: every product that isn't Discontinued (a blank language property gets every language). */
export function translationFilter(s: SalsifyTasksSettings): string {
  const { statusProperty, excludeValue } = s.salsify;
  return `=${quote(statusProperty)}:^${quote(excludeValue)}`;
}

/** Google's code for the source locale ("en-US" → "en"). */
export const sourceCode = (s: SalsifyTasksSettings) => s.translations.sourceLocale.split("-")[0].toLowerCase();
