import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// SKU Clean Up against a stand-in Walmart (report and retire calls) and Salsify: Review lists and retires nothing;
// retiring re-checks Salsify; Live retires within its limit and nothing over it; recently retired SKUs are pending.
const enabled = !!process.env.TEST_DATABASE_URL;

const salsify: Record<string, string | undefined> = {};
vi.mock("@/lib/salsify", async (orig) => ({
  ...(await orig<typeof import("@/lib/salsify")>()),
  readSalsifyValues: vi.fn(async (_k: string, _o: string, id: string) => (id in salsify ? (salsify[id] === undefined ? [] : [salsify[id]!]) : null)),
}));
vi.mock("@/lib/user-credentials", async (orig) => ({ ...(await orig<typeof import("@/lib/user-credentials")>()), getUserSecret: vi.fn(async () => "salsify-key") }));

const retired: string[] = [];
const failing = new Set<string>();
vi.mock("@/lib/walmart-comms/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/walmart-comms/client")>()),
  walmartRequest: vi.fn(async (_c: unknown, method: string, path: string) => {
    if (method !== "DELETE") throw new Error(`unexpected ${method} ${path}`);
    const sku = decodeURIComponent(path.replace("/v3/items/", ""));
    if (failing.has(sku)) throw new Error("Walmart DELETE /v3/items failed (400): bad SKU");
    retired.push(sku);
    return { sku, message: "Thank you. Your item has been submitted for retirement from Walmart Catalog." };
  }),
}));

const HEADER = "SKU,Item ID,Product Name,Lifecycle Status,Publish Status,Lagtime Category";
const report = { csv: "" };
vi.mock("@/lib/walmart-comms/item-sync/report", () => ({
  findRecentReport: vi.fn(async () => ({ requestId: "req", status: "READY", version: "v6", submittedAt: new Date() })),
  requestReport: vi.fn(),
  reportStatus: vi.fn(),
  downloadReport: vi.fn(async () => new TextEncoder().encode(report.csv)),
}));

describe.skipIf(!enabled)("SKU Clean Up (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { setSetting, getSetting, SETTING_DEFAULTS } = await import("@/lib/settings");
  const { encrypt } = await import("@/lib/crypto");
  const { runCleanupScan, startRetire } = await import("@/lib/walmart-comms/sku-cleanup/runner");
  const actor = { id: null, email: "tester@example.com" };
  const noWait = async () => undefined;

  const scan = async () => {
    const id = await runCleanupScan({ actor, trigger: "manual", wait: noWait });
    return prisma.walmartCleanupRun.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { sku: "asc" } } } });
  };
  const items = (r: { items: { sku: string; status: string }[] }) => Object.fromEntries(r.items.map((i) => [i.sku, i.status]));
  const settings = async (patch: Partial<Awaited<ReturnType<typeof getSetting<"walmartSkuCleanup">>>>) => setSetting("walmartSkuCleanup", { ...(await getSetting("walmartSkuCleanup")), ...patch });

  beforeAll(async () => {
    await prisma.walmartCleanupRun.deleteMany({});
    await setSetting("walmartComms", { ...SETTING_DEFAULTS.walmartComms, api: { encClientId: encrypt("wm-client"), encClientSecret: encrypt("wm-secret") } });
    await setSetting("walmartItemSync", { ...SETTING_DEFAULTS.walmartItemSync, orgId: "org-1", keyUserId: "someone" });
    await setSetting("walmartSkuCleanup", SETTING_DEFAULTS.walmartSkuCleanup);
    report.csv = [HEADER, "D1,1,Disc one,ACTIVE,PUBLISHED,Tools", "D2,2,Disc two,ACTIVE,UNPUBLISHED,Tools", "D3,3,Disc three,ACTIVE,PUBLISHED,Tools", "OK1,4,Fine,ACTIVE,PUBLISHED,Tools", "ARC,5,Archived,ARCHIVED,UNPUBLISHED,Tools", "NOPE,6,Not in Salsify,ACTIVE,PUBLISHED,Tools"].join("\n");
    Object.assign(salsify, { D1: "Discontinued", D2: "discontinued", D3: "Discontinued", OK1: "Active", ARC: "Discontinued" });
  });
  beforeEach(() => {
    retired.length = 0;
    failing.clear();
  });
  afterAll(async () => {
    await prisma.walmartCleanupRun.deleteMany({});
    for (const k of ["walmartSkuCleanup", "walmartItemSync", "walmartComms"] as const) await setSetting(k, SETTING_DEFAULTS[k] as never);
  });

  it("Review: lists discontinued active SKUs (published or not) and retires nothing", async () => {
    const r = await scan();
    expect(r).toMatchObject({ status: "DONE", mode: "REVIEW", active: 5, found: 3, missing: 1, pending: 0 });
    expect(items(r)).toEqual({ D1: "FOUND", D2: "FOUND", D3: "FOUND", NOPE: "MISSING" });
    expect(retired).toEqual([]);
  });

  it("retires only the chosen SKUs, re-checking Salsify first", async () => {
    const run = await prisma.walmartCleanupRun.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
    salsify.D2 = "Active"; // changed since the scan
    await startRetire(run.id, ["D1", "D2"], actor, { wait: noWait, await: true });
    const r = await prisma.walmartCleanupRun.findUniqueOrThrow({ where: { id: run.id }, include: { items: true } });
    expect(retired).toEqual(["D1"]);
    expect(items(r)).toMatchObject({ D1: "RETIRED", D2: "SKIPPED", D3: "FOUND" });
    expect(r).toMatchObject({ status: "DONE", retired: 1, found: 1 });
    expect(r.items.find((i) => i.sku === "D1")).toMatchObject({ retiredBy: "tester@example.com" });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "walmart_comms.sku_cleanup.retired" }, orderBy: { createdAt: "desc" } });
    expect(audit.metadata).toMatchObject({ sku: "D1" });
    await expect(startRetire(run.id, ["D1"], actor, { wait: noWait, await: true })).rejects.toThrow(/None of these SKUs/);
    salsify.D2 = "Discontinued";
  });

  it("lists a SKU retired in the last 7 days as pending", async () => {
    const r = await scan();
    expect(items(r)).toMatchObject({ D1: "PENDING", D2: "FOUND", D3: "FOUND" });
    expect(r).toMatchObject({ found: 2, pending: 1 });
  });

  it("Live: retires what it finds within the limit; a Walmart error is recorded", async () => {
    await settings({ mode: "LIVE", maxPerRun: 5 });
    failing.add("D3");
    const r = await scan();
    expect(retired).toEqual(["D2"]);
    expect(items(r)).toMatchObject({ D1: "PENDING", D2: "RETIRED", D3: "FAILED" });
    expect(r).toMatchObject({ status: "DONE", retired: 1, failed: 1 });
    expect(r.items.find((i) => i.sku === "D3")?.detail).toMatch(/bad SKU/);
  });

  it("Live: over the limit, retires nothing and waits for review", async () => {
    await prisma.walmartCleanupRun.deleteMany({});
    await settings({ mode: "LIVE", maxPerRun: 2 });
    const r = await scan();
    expect(retired).toEqual([]);
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(/Found 3 discontinued SKUs, more than the Live limit of 2/);
    expect(items(r)).toMatchObject({ D1: "FOUND", D2: "FOUND", D3: "FOUND" });
    // a person can still retire them from the run
    await startRetire(r.id, "all", actor, { wait: noWait, await: true });
    expect(retired.sort()).toEqual(["D1", "D2", "D3"]);
    await settings({ mode: "REVIEW", maxPerRun: 50 });
  });

  it("exports every SKU of a run, past the page's 1,000, following the filter", async () => {
    const { cleanupCsv } = await import("@/lib/walmart-comms/sku-cleanup/export");
    const run = await prisma.walmartCleanupRun.create({ data: { mode: "REVIEW", trigger: "manual", source: "upload", status: "DONE" } });
    await prisma.walmartCleanupItem.createMany({ data: Array.from({ length: 1353 }, (_, i) => ({ runId: run.id, sku: `SKU-${String(i).padStart(4, "0")}`, title: `Item, ${i}`, publishStatus: "PUBLISHED", salsifyStatus: "Discontinued", status: i < 1300 ? ("FOUND" as const) : ("MISSING" as const) })) });
    const all = (await cleanupCsv(run.id, null))!;
    const lines = all.csv.trim().split(/\r?\n/);
    expect(all.rows).toBe(1353);
    expect(lines).toHaveLength(1354);
    expect(lines[0]).toBe("sku,product_name,publish_status,salsify_status,result,detail,retired_at,retired_by");
    expect(lines[1]).toBe('SKU-0000,"Item, 0",PUBLISHED,Discontinued,To retire,,,');
    expect((await cleanupCsv(run.id, "MISSING"))!.rows).toBe(53);
    expect(await cleanupCsv("no-such-run", null)).toBeNull();
    await prisma.walmartCleanupRun.delete({ where: { id: run.id } });
  });

  it("stops retiring when asked", async () => {
    await prisma.walmartCleanupRun.deleteMany({});
    const r = await scan();
    let calls = 0;
    await startRetire(r.id, "all", actor, {
      await: true,
      wait: async () => {
        if (++calls === 1) await prisma.walmartCleanupRun.update({ where: { id: r.id }, data: { stopRequestedBy: "boss@example.com" } });
      },
    });
    const after = await prisma.walmartCleanupRun.findUniqueOrThrow({ where: { id: r.id }, include: { items: true } });
    expect(retired).toEqual(["D1"]);
    expect(after.status).toBe("FAILED");
    expect(after.error).toMatch(/Stopped by boss@example.com while retiring/);
    expect(items(after)).toMatchObject({ D1: "RETIRED", D2: "FOUND", D3: "FOUND" });
  });
});
