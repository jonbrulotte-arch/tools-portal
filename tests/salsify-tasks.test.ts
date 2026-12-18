import { describe, expect, it } from "vitest";
import { SETTING_DEFAULTS } from "@/lib/settings";
import { buildPayload, hashValue, isBlank, localizedValues, planProduct, requestedLanguages, stateKey, translateValue, translationFilter, sourceCode, valueText } from "@/lib/salsify-tasks/translations/plan";
import { googleTranslator, htmlUnescape, parseTranslation, splitText } from "@/lib/salsify-tasks/google-translate";
import { salsifyTasksSettingsSchema, translationChangeFilter } from "@/lib/salsify-tasks/schemas";

const S = SETTING_DEFAULTS.salsifyTasks;
const LANGS = S.translations.languages;
const FR = LANGS[0];
const ES = LANGS[1];

describe("requestedLanguages", () => {
  it("reads a list of names, a single name, a comma list and a localized value", () => {
    expect(requestedLanguages(["French", "Spanish"], LANGS).languages).toEqual([FR, ES]);
    expect(requestedLanguages("Spanish", LANGS).languages).toEqual([ES]);
    expect(requestedLanguages("spanish, french", LANGS).languages).toEqual([FR, ES]);
    expect(requestedLanguages({ "en-US": ["French"] }, LANGS).languages).toEqual([FR]);
  });
  it("Both / All means every language; locale and Google codes also match", () => {
    expect(requestedLanguages("Both", LANGS).languages).toEqual([FR, ES]);
    expect(requestedLanguages(["fr-CA"], LANGS).languages).toEqual([FR]);
    expect(requestedLanguages(["es"], LANGS).languages).toEqual([ES]);
  });
  it("blank means none; unknown names are reported", () => {
    expect(requestedLanguages(null, LANGS)).toEqual({ languages: [], unknown: [], blank: true });
    expect(requestedLanguages([""], LANGS).blank).toBe(true);
    expect(requestedLanguages([], LANGS).languages).toEqual([]);
    expect(requestedLanguages(["German", "French"], LANGS)).toEqual({ languages: [FR], unknown: ["German"], blank: false });
  });
});

describe("localizedValues", () => {
  it("reads a localized object, and takes a plain value as the source locale", () => {
    expect(localizedValues({ "en-US": "Red", "fr-CA": "Rouge", "es-MX": "" }, "en-US")).toEqual({ "en-US": "Red", "fr-CA": "Rouge" });
    expect(localizedValues({ "en-US": ["a", "b"] }, "en-US")).toEqual({ "en-US": ["a", "b"] });
    expect(localizedValues("Red", "en-US")).toEqual({ "en-US": "Red" });
    expect(localizedValues(null, "en-US")).toEqual({});
  });
  it("blank checks and hashes ignore surrounding spaces", () => {
    expect(isBlank(["", " "])).toBe(true);
    expect(isBlank("x")).toBe(false);
    expect(hashValue(" Red ")).toBe(hashValue("Red"));
    expect(hashValue(["a"])).not.toBe(hashValue("a"));
  });
});

describe("planProduct", () => {
  const base = { properties: ["Item Name", "Color", "Feature Bullets"], sourceLocale: "en-US", languages: LANGS, languageProperty: "Translation Language" };
  const plan = (record: Record<string, unknown>, states = new Map<string, string>()) => planProduct(record, { ...base, states });

  it("a blank language value is translated (Missing)", () => {
    const p = plan({ "Translation Language": ["French"], "Item Name": { "en-US": "Hose clamp" } });
    expect(p.items).toEqual([expect.objectContaining({ property: "Item Name", action: "translate", reason: "MISSING", source: "Hose clamp", before: null })]);
  });
  it("a blank Translation Language gets every language, then the values are translated", () => {
    for (const lang of [undefined, [], "", [""]]) {
      const p = plan({ "Translation Language": lang, "Item Name": { "en-US": "Hose clamp", "es-MX": "Abrazadera" } });
      expect(p).toMatchObject({ languagesAdded: true, languageNames: ["French", "Spanish"] });
      expect(p.items.map((i) => `${i.language.locale}/${i.action}`)).toEqual(["fr-CA/translate", "es-MX/baseline"]);
    }
  });
  it("a blank Translation Language with no English anywhere: left alone", () => {
    const p = plan({ "Translation Language": [], "Item Name": { "en-US": "", "fr-CA": "Collier" }, Color: "" });
    expect(p).toMatchObject({ languagesAdded: false, languageNames: [], items: [] });
  });
  it("an unknown language name isn't replaced", () => {
    const p = plan({ "Translation Language": ["German"], "Item Name": { "en-US": "Hose clamp" } });
    expect(p).toMatchObject({ languagesAdded: false, items: [], unknownLanguages: ["German"] });
  });
  it("an existing translation seen for the first time is baselined, not translated", () => {
    const p = plan({ "Translation Language": ["French"], "Item Name": { "en-US": "Hose clamp", "fr-CA": "Collier" } });
    expect(p.items[0]).toMatchObject({ action: "baseline", reason: null, before: "Collier" });
  });
  it("English changed since: translated again; unchanged: skipped", () => {
    const rec = { "Translation Language": ["French"], "Item Name": { "en-US": "Hose clamp", "fr-CA": "Collier" } };
    const changed = new Map([[stateKey("Item Name", "fr-CA"), hashValue("Old name")]]);
    expect(plan(rec, changed).items[0]).toMatchObject({ action: "translate", reason: "ENGLISH_CHANGED" });
    const same = new Map([[stateKey("Item Name", "fr-CA"), hashValue("Hose clamp")]]);
    expect(plan(rec, same).items[0]).toMatchObject({ action: "skip" });
  });
  it("blank English is left alone (a translation is never cleared)", () => {
    const p = plan({ "Translation Language": "Both", "Item Name": { "en-US": "", "fr-CA": "Collier" }, Color: { "fr-CA": "Rouge" } });
    expect(p.items).toEqual([]);
  });
  it("one item per property × requested language, in settings order", () => {
    const p = plan({ "Translation Language": ["Spanish", "French"], "Item Name": { "en-US": "Clamp" }, "Feature Bullets": { "en-US": ["Strong", "Light"], "es-MX": ["Fuerte", "Ligero"] } });
    expect(p.items.map((i) => `${i.property}/${i.language.locale}/${i.action}`)).toEqual(["Item Name/fr-CA/translate", "Item Name/es-MX/translate", "Feature Bullets/fr-CA/translate", "Feature Bullets/es-MX/baseline"]);
  });
});

describe("translateValue", () => {
  const fake = async (s: string) => `[${s}]`;
  it("translates text, and lists item by item in order", async () => {
    expect(await translateValue("Red", fake)).toBe("[Red]");
    expect(await translateValue(["Strong", "Light"], fake)).toEqual(["[Strong]", "[Light]"]);
  });
  it("keeps the ' | ' separator, and leaves text with no letters alone", async () => {
    expect(await translateValue(["Warning | Keep away from fire", "12 | 3/4"], fake)).toEqual(["[Warning] | [Keep away from fire]", "12 | 3/4"]);
    expect(await translateValue("12", fake)).toBe("12");
    expect(await translateValue(["", "Red"], fake)).toEqual(["", "[Red]"]);
  });
});

describe("buildPayload", () => {
  it("writes each changed property's whole localized value, keeping the other locales", () => {
    const values = { "Item Name": { "en-US": "Clamp", "es-MX": "Abrazadera" }, Color: { "en-US": "Red" } };
    expect(buildPayload(values, [{ property: "Item Name", locale: "fr-CA", value: "Collier" }])).toEqual({ "Item Name": { "en-US": "Clamp", "es-MX": "Abrazadera", "fr-CA": "Collier" } });
    expect(values["Item Name"]).not.toHaveProperty("fr-CA");
  });
  it("valueText joins lists one per line", () => {
    expect(valueText(["a", "b"])).toBe("a\nb");
    expect(valueText(null)).toBe("");
  });
});

describe("translationFilter", () => {
  it("every product that isn't Discontinued (^ is not)", () => {
    expect(translationFilter(S)).toBe("='Inventory Status':^'Discontinued'");
    expect(translationFilter({ ...S, salsify: { ...S.salsify, excludeValue: "It's gone" } })).toBe("='Inventory Status':^'It\\'s gone'");
    expect(sourceCode(S)).toBe("en");
  });
});

describe("Google Translate", () => {
  it("parses the mobile page's result and decodes entities", () => {
    expect(parseTranslation('<html><div class="result-container">Collier de serrage &amp; joint l&#39;eau</div></html>')).toBe("Collier de serrage & joint l'eau");
    expect(parseTranslation("<html>Our systems have detected unusual traffic</html>")).toBeNull();
    expect(htmlUnescape("&quot;x&quot; &#x00E9; &lt;b&gt;")).toBe('"x" é <b>');
  });
  it("splits long text at sentence ends", () => {
    const text = `${"A short sentence. ".repeat(400)}End.`;
    const parts = splitText(text, 1000);
    expect(parts.every((p) => p.length <= 1000)).toBe(true);
    expect(parts.join("")).toBe(text);
    expect(splitText("short")).toEqual(["short"]);
  });
  it("calls the free endpoint, one at a time, and retries a 429", async () => {
    const urls: string[] = [];
    let calls = 0;
    const t = googleTranslator({
      wait: async () => undefined,
      minIntervalMs: 0,
      fetch: async (url) => {
        urls.push(url);
        calls++;
        if (calls === 1) return new Response("busy", { status: 429 });
        const q = new URL(url).searchParams.get("q");
        return new Response(`<div class="result-container">fr:${q}</div>`, { status: 200 });
      },
    });
    expect(await Promise.all([t.translate("Red", "fr"), t.translate("Blue", "fr")])).toEqual(["fr:Red", "fr:Blue"]);
    expect(urls[0]).toContain("translate.google.com/m?sl=en&tl=fr&q=Red");
    expect(t.requests()).toBe(3);
  });
  it("gives up with a clear error when Google keeps refusing", async () => {
    const t = googleTranslator({ wait: async () => undefined, minIntervalMs: 0, fetch: async () => new Response("<html>blocked</html>", { status: 200 }) });
    await expect(t.translate("Red", "fr")).rejects.toThrow("didn't return a translation");
  });
});

describe("settings schema", () => {
  const ok = { salsify: { ...S.salsify, orgId: "s-1" }, translations: S.translations };
  it("accepts the defaults", () => {
    expect(salsifyTasksSettingsSchema.safeParse(ok).success).toBe(true);
  });
  it("rejects a duplicate locale, the source locale as a language, and bad codes", () => {
    const withLangs = (languages: typeof LANGS) => salsifyTasksSettingsSchema.safeParse({ ...ok, translations: { ...ok.translations, languages } }).success;
    expect(withLangs([FR, { ...ES, locale: "fr-CA" }])).toBe(false);
    expect(withLangs([{ ...FR, locale: "en-US" }])).toBe(false);
    expect(withLangs([{ ...FR, google: "French" }])).toBe(false);
    expect(withLangs([])).toBe(false);
  });
  it("the Log filter reads the query string", () => {
    const w = translationChangeFilter(new URLSearchParams("run=r1&locale=fr-CA&reason=MISSING&status=BOGUS&q=ABC"));
    expect(translationChangeFilter(new URLSearchParams("reason=LANGUAGES_SET"))).toEqual({ reason: "LANGUAGES_SET" });
    expect(w).toEqual({ runId: "r1", locale: "fr-CA", reason: "MISSING", productId: { contains: "ABC", mode: "insensitive" } });
  });
});
