import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Salsify Task Manager → Translations against a stand-in Salsify and translator: the first run translates only
// what's missing and records existing translations; a changed English is translated again; a failed Salsify update
// is retried next run; a translator that keeps failing stops the run; Stop, the schedule and the test.
const enabled = !!process.env.TEST_DATABASE_URL;

const salsify: Record<string, Record<string, unknown>> = {};
const writes: { id: string; props: Record<string, unknown> }[] = [];
const failWrites = new Set<string>();
let lastFilter = "";
vi.mock("@/lib/salsify", async (orig) => ({
  ...(await orig<typeof import("@/lib/salsify")>()),
  iterateSalsifyFilter: vi.fn(async function* (_k: string, _o: string, filter: string) {
    lastFilter = filter;
    const records = Object.entries(salsify).map(([id, r]) => ({ id, record: { "salsify:id": id, ...structuredClone(r) } }));
    yield { records, total: records.length };
  }),
  readSalsifyRecord: vi.fn(async (_k: string, _o: string, id: string) => (salsify[id] ? { "salsify:id": id, ...structuredClone(salsify[id]) } : null)),
  updateSalsifyProperties: vi.fn(async (_k: string, _o: string, id: string, props: Record<string, unknown>) => {
    if (failWrites.has(id)) throw new Error("The Salsify key can't edit product (HTTP 403)");
    writes.push({ id, props: structuredClone(props) });
    Object.assign(salsify[id], structuredClone(props));
  }),
}));
vi.mock("@/lib/user-credentials", async (orig) => ({ ...(await orig<typeof import("@/lib/user-credentials")>()), getUserSecret: vi.fn(async () => "salsify-key") }));

const translated: string[] = [];
const fake = { translate: async (text: string, target: string) => (translated.push(`${target}:${text}`), `${target}:${text}`) };
const broken = { translate: async () => Promise.reject(new Error("Google Translate is refusing requests (HTTP 429)")) };

describe.skipIf(!enabled)("Salsify translations (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { setSetting, SETTING_DEFAULTS } = await import("@/lib/settings");
  const { zonedParts } = await import("@/lib/timezone");
  const runner = await import("@/lib/salsify-tasks/translations/runner");
  const actor = { id: null, email: "tester@example.com" };
  const D = SETTING_DEFAULTS.salsifyTasks;

  const run = async (translator: { translate: (t: string, l: string) => Promise<string> } = fake) => {
    writes.length = 0;
    translated.length = 0;
    const id = await runner.runTranslations({ actor, trigger: "manual", translator, wait: async () => undefined });
    return prisma.salsifyTaskRun.findUniqueOrThrow({ where: { id }, include: { changes: { orderBy: [{ productId: "asc" }, { property: "asc" }, { locale: "asc" }] } } });
  };
  const reset = async () => {
    await prisma.salsifyTranslationChange.deleteMany({});
    await prisma.salsifyTaskRun.deleteMany({});
    await prisma.salsifyTranslationState.deleteMany({});
    for (const k of Object.keys(salsify)) delete salsify[k];
    failWrites.clear();
    writes.length = 0;
  };

  beforeAll(async () => {
    await setSetting("salsifyTasks", { ...D, salsify: { ...D.salsify, orgId: "org-1", keyUserId: "someone" } });
  });
  beforeEach(reset);
  afterAll(async () => {
    await reset();
    await prisma.setting.deleteMany({ where: { key: "salsifyTasks" } });
  });

  it("first run: translates what's missing, records existing translations, keeps every locale", async () => {
    salsify["A-1"] = {
      "Translation Language": ["French", "Spanish"],
      "Inventory Status": "Active",
      "Item Name": { "en-US": "Hose clamp", "es-MX": "Abrazadera" },
      "Feature Bullets": { "en-US": ["Strong", "Light"] },
      "Warning Description": { "en-US": ["Warning | Keep dry"] },
    };
    salsify["B-2"] = { "Translation Language": ["German"], "Item Name": { "en-US": "Nothing" } };
    const r = await run();
    expect(lastFilter).toBe("='Inventory Status':^'Discontinued'");
    expect(r).toMatchObject({ status: "DONE", scanned: 2, productsUpdated: 1, translated: 5, baselined: 1, skipped: 1, failed: 0, languagesAdded: 0 });
    expect(r.error).toContain('"German" (1 product)');
    expect(salsify["B-2"]["Translation Language"]).toEqual(["German"]);
    // one update, whole localized values
    expect(writes).toHaveLength(1);
    expect(writes[0].props["Item Name"]).toEqual({ "en-US": "Hose clamp", "es-MX": "Abrazadera", "fr-CA": "fr:Hose clamp" });
    expect(writes[0].props["Feature Bullets"]).toEqual({ "en-US": ["Strong", "Light"], "fr-CA": ["fr:Strong", "fr:Light"], "es-MX": ["es:Strong", "es:Light"] });
    expect(writes[0].props["Warning Description"]).toMatchObject({ "fr-CA": ["fr:Warning | fr:Keep dry"] });
    expect(r.changes.map((c) => `${c.property}/${c.locale}/${c.reason}/${c.status}`)).toEqual([
      "Feature Bullets/es-MX/MISSING/DONE",
      "Feature Bullets/fr-CA/MISSING/DONE",
      "Item Name/fr-CA/MISSING/DONE",
      "Warning Description/es-MX/MISSING/DONE",
      "Warning Description/fr-CA/MISSING/DONE",
    ]);
    expect(await prisma.salsifyTranslationState.count({ where: { productId: "A-1" } })).toBe(6);
    const audits = await prisma.auditLog.count({ where: { action: { startsWith: "salsify_tasks.translations." }, targetId: r.id } });
    expect(audits).toBe(3); // started, product updated, finished

    // nothing changed: nothing to do
    const again = await run();
    expect(again).toMatchObject({ status: "DONE", translated: 0, baselined: 0, skipped: 2 });
    expect(writes).toHaveLength(0);
  });

  it("a blank Translation Language is set to every language, with the translations, in one update", async () => {
    salsify["L-1"] = { "Translation Language": [], "Item Name": { "en-US": "Clamp" }, Color: { "en-US": "Red" } };
    salsify["L-2"] = { "Item Name": { "en-US": "Hook", "fr-CA": "Crochet", "es-MX": "Gancho" } };
    salsify["L-3"] = { "Translation Language": [], "Item Name": { "en-US": "" } };
    const r = await run();
    expect(r).toMatchObject({ status: "DONE", languagesAdded: 2, productsUpdated: 2, translated: 4, baselined: 2, skipped: 1, failed: 0 });
    const w1 = writes.find((w) => w.id === "L-1")!;
    expect(w1.props["Translation Language"]).toEqual(["French", "Spanish"]);
    expect(w1.props["Item Name"]).toEqual({ "en-US": "Clamp", "fr-CA": "fr:Clamp", "es-MX": "es:Clamp" });
    // every language already translated: the language alone is written
    expect(writes.find((w) => w.id === "L-2")!.props).toEqual({ "Translation Language": ["French", "Spanish"] });
    // no English: untouched
    expect(writes.some((w) => w.id === "L-3")).toBe(false);
    expect(salsify["L-3"]["Translation Language"]).toEqual([]);
    const langRows = r.changes.filter((c) => c.reason === "LANGUAGES_SET");
    expect(langRows.map((c) => [c.productId, c.property, c.locale, c.after, c.status])).toEqual([
      ["L-1", "Translation Language", "", ["French", "Spanish"], "DONE"],
      ["L-2", "Translation Language", "", ["French", "Spanish"], "DONE"],
    ]);
    // next run: the languages are there and everything is up to date
    expect(await run()).toMatchObject({ languagesAdded: 0, translated: 0, skipped: 3 });
  });

  it("when every translation fails, a blank Translation Language stays blank", async () => {
    salsify["M-1"] = { "Translation Language": [], Color: { "en-US": "Red" } };
    const r = await run(broken);
    expect(r).toMatchObject({ languagesAdded: 0, failed: 2 });
    expect(writes).toHaveLength(0);
    expect(salsify["M-1"]["Translation Language"]).toEqual([]);
  });

  it("a changed English value is translated again, replacing the old translation", async () => {
    salsify["A-1"] = { "Translation Language": "Both", "Item Name": { "en-US": "Hose clamp", "fr-CA": "Collier", "es-MX": "Abrazadera" } };
    expect(await run()).toMatchObject({ baselined: 2, translated: 0 });
    (salsify["A-1"]["Item Name"] as Record<string, string>)["en-US"] = "Hose clamp, stainless";
    const r = await run();
    expect(r).toMatchObject({ translated: 2, productsUpdated: 1 });
    expect(r.changes.map((c) => [c.locale, c.reason, c.before, c.after])).toEqual([
      ["es-MX", "ENGLISH_CHANGED", "Abrazadera", "es:Hose clamp, stainless"],
      ["fr-CA", "ENGLISH_CHANGED", "Collier", "fr:Hose clamp, stainless"],
    ]);
    expect(salsify["A-1"]["Item Name"]).toEqual({ "en-US": "Hose clamp, stainless", "fr-CA": "fr:Hose clamp, stainless", "es-MX": "es:Hose clamp, stainless" });
  });

  it("a failed Salsify update is logged and tried again next run", async () => {
    salsify["C-3"] = { "Translation Language": ["French"], Color: { "en-US": "Red" } };
    failWrites.add("C-3");
    const r = await run();
    expect(r).toMatchObject({ status: "DONE", translated: 0, failed: 1 });
    expect(r.changes[0]).toMatchObject({ status: "FAILED", after: "fr:Red" });
    expect(r.changes[0].error).toContain("HTTP 403");
    expect(await prisma.salsifyTranslationState.count()).toBe(0);
    failWrites.clear();
    expect(await run()).toMatchObject({ translated: 1, failed: 0 });
  });

  it("a translator that keeps failing stops the run, and nothing is written", async () => {
    for (let i = 0; i < 8; i++) salsify[`D-${i}`] = { "Translation Language": ["French"], Color: { "en-US": `Colour ${i}` } };
    const r = await run(broken);
    expect(r.status).toBe("FAILED");
    expect(r.error).toContain("failed 5 times in a row");
    expect(r.failed).toBe(5);
    expect(writes).toHaveLength(0);
    // English is never written in place of a translation
    expect(Object.values(salsify).every((p) => !(p.Color as Record<string, string>)["fr-CA"])).toBe(true);
  });

  it("an empty translation counts as a failure", async () => {
    salsify["E-1"] = { "Translation Language": ["French"], Color: { "en-US": "Red" } };
    const r = await run({ translate: async () => "  " });
    expect(r).toMatchObject({ translated: 0, failed: 1 });
    expect(writes).toHaveLength(0);
  });

  it("Stop: a stalled run is failed at once; one already finished can't be stopped", async () => {
    const stalled = await prisma.salsifyTaskRun.create({ data: { task: runner.TRANSLATIONS_TASK, trigger: "manual", updatedAt: new Date(Date.now() - runner.STALL_MS - 60_000) } });
    expect(await runner.stopSalsifyTaskRun(stalled.id, actor)).toEqual({ stopped: true });
    expect(await prisma.salsifyTaskRun.findUniqueOrThrow({ where: { id: stalled.id } })).toMatchObject({ status: "FAILED", stopRequestedBy: actor.email });
    await expect(runner.stopSalsifyTaskRun(stalled.id, actor)).rejects.toThrow("already finished");
    // a run that's going blocks another
    await prisma.salsifyTaskRun.create({ data: { task: runner.TRANSLATIONS_TASK, trigger: "manual" } });
    await expect(runner.runTranslations({ actor, trigger: "manual", translator: fake })).rejects.toThrow("already in progress");
  });

  it("the schedule runs when due", async () => {
    salsify["F-1"] = { "Translation Language": ["French"], Color: { "en-US": "Red" } };
    const now = new Date();
    const tz = "America/Los_Angeles";
    const hour = zonedParts(now, tz).hour;
    await setSetting("salsifyTasks", { ...D, salsify: { ...D.salsify, orgId: "org-1", keyUserId: "someone" }, translations: { ...D.translations, schedule: { enabled: false, frequency: "daily", weekday: 1, hour, timezone: tz } } });
    await runner.runScheduledSalsifyTranslations(now);
    expect(await prisma.salsifyTaskRun.count()).toBe(0);
    await setSetting("salsifyTasks", { ...D, salsify: { ...D.salsify, orgId: "org-1", keyUserId: "someone" }, translations: { ...D.translations, schedule: { enabled: true, frequency: "daily", weekday: 1, hour, timezone: tz } } });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => new Response(`<div class="result-container">fr:${new URL(String(url)).searchParams.get("q")}</div>`));
    await runner.runScheduledSalsifyTranslations(now);
    vi.restoreAllMocks();
    const r = await prisma.salsifyTaskRun.findFirstOrThrow();
    expect(r).toMatchObject({ trigger: "schedule", startedBy: "translation schedule", status: "DONE", translated: 1 });
    await setSetting("salsifyTasks", { ...D, salsify: { ...D.salsify, orgId: "org-1", keyUserId: "someone" } });
  });

  it("test translation writes nothing", async () => {
    salsify["G-1"] = { "Translation Language": ["French"], "Inventory Status": "Discontinued", "Item Name": { "en-US": "Clamp", "fr-CA": "Collier" }, Color: { "en-US": "Red" } };
    const t = await runner.testTranslation("G-1", actor, { translator: fake });
    expect(t).toMatchObject({ excluded: true, languages: ["French"], languagesAdded: false });
    expect(t.rows.map((x) => [x.property, x.action, x.after])).toEqual([
      ["Item Name", "baseline", null],
      ["Color", "translate", "fr:Red"],
    ]);
    const all = await runner.testTranslation("G-1", actor, { translator: fake, all: true });
    expect(all.rows[0].after).toBe("fr:Clamp");
    expect(writes).toHaveLength(0);
    expect(await prisma.salsifyTranslationState.count()).toBe(0);
    salsify["G-2"] = { Color: { "en-US": "Red" } };
    expect(await runner.testTranslation("G-2", actor, { translator: fake })).toMatchObject({ languagesAdded: true, languages: ["French", "Spanish"] });
    expect(writes).toHaveLength(0);
    await expect(runner.testTranslation("NOPE", actor, { translator: fake })).rejects.toThrow("isn't in Salsify");
  });
});
