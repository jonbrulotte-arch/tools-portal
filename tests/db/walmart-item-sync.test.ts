import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Item ID Sync against a stand-in Walmart report and Salsify: preview lists changes and writes nothing; live writes
// the four properties in one call; the next run skips unchanged items; a recent report is reused, a new one waited on.
const enabled = !!process.env.TEST_DATABASE_URL;

const P = { itemId: "WM.com MP Item ID", itemName: "WM.com MP Item Name", status: "WM.com MP Status", category: "WM.com MP Category" };
const salsify: Record<string, Record<string, unknown>> = {};
const reads: string[] = [];
const writes: { id: string; props: Record<string, unknown> }[] = [];
vi.mock("@/lib/salsify", async (orig) => ({
  ...(await orig<typeof import("@/lib/salsify")>()),
  readSalsifyRecord: vi.fn(async (_k: string, _o: string, id: string) => {
    reads.push(id);
    return salsify[id] ? { "salsify:id": id, ...salsify[id] } : null;
  }),
  updateSalsifyProperties: vi.fn(async (_k: string, _o: string, id: string, props: Record<string, unknown>) => {
    writes.push({ id, props });
    Object.assign(salsify[id], props);
  }),
}));
vi.mock("@/lib/user-credentials", async (orig) => ({ ...(await orig<typeof import("@/lib/user-credentials")>()), getUserSecret: vi.fn(async () => "salsify-key") }));

const HEADER = "SKU,Item ID,Product Name,Lifecycle Status,Publish Status,Lagtime Category";
const report = { csv: "", recent: null as null | { requestId: string; status: string }, statuses: [] as string[], calls: [] as string[] };
vi.mock("@/lib/walmart-comms/item-sync/report", () => ({
  findRecentReport: vi.fn(async () => {
    report.calls.push("find");
    return report.recent ? { ...report.recent, version: "v6", submittedAt: new Date() } : null;
  }),
  requestReport: vi.fn(async () => {
    report.calls.push("request");
    return { requestId: "req-new", status: "RECEIVED", version: "v6", submittedAt: new Date() };
  }),
  reportStatus: vi.fn(async (_c: unknown, id: string) => {
    report.calls.push(`status:${id}`);
    return { requestId: id, status: report.statuses.shift() ?? "READY", version: "v6", submittedAt: new Date() };
  }),
  downloadReport: vi.fn(async (_c: unknown, id: string) => {
    report.calls.push(`download:${id}`);
    return new TextEncoder().encode(report.csv);
  }),
}));

describe.skipIf(!enabled)("Item ID Sync (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { setSetting, getSetting, SETTING_DEFAULTS } = await import("@/lib/settings");
  const { encrypt } = await import("@/lib/crypto");
  const { runItemSync, stopItemSyncRun } = await import("@/lib/walmart-comms/item-sync/runner");
  const { readItemReport } = await import("@/lib/walmart-comms/item-sync/plan");
  const actor = { id: null, email: "tester@example.com" };
  const noWait = async () => undefined;

  const run = async (opts: { full?: boolean; upload?: boolean; wait?: (ms: number) => Promise<unknown> } = {}) => {
    reads.length = 0;
    writes.length = 0;
    report.calls.length = 0;
    const upload = opts.upload ? { fileName: "ItemReport.csv", rows: readItemReport(report.csv).rows } : undefined;
    const id = await runItemSync({ actor, trigger: "manual", full: opts.full, upload, wait: opts.wait ?? noWait });
    return prisma.walmartItemRun.findUniqueOrThrow({ where: { id }, include: { changes: { orderBy: { sku: "asc" } } } });
  };
  const mode = async (m: "PREVIEW" | "LIVE") => setSetting("walmartItemSync", { ...(await getSetting("walmartItemSync")), mode: m });

  beforeAll(async () => {
    await prisma.walmartItemRun.deleteMany({});
    await prisma.walmartItemSync.deleteMany({});
    await setSetting("walmartComms", { ...SETTING_DEFAULTS.walmartComms, api: { encClientId: encrypt("wm-client"), encClientSecret: encrypt("wm-secret") } });
    await setSetting("walmartItemSync", { ...SETTING_DEFAULTS.walmartItemSync, orgId: "org-1", keyUserId: "someone" });
    report.csv = [HEADER, "A1,111,Wrench,ACTIVE,PUBLISHED,Tools", "A2,222,Socket,ARCHIVED,UNPUBLISHED,", "A3,333,Level,ACTIVE,PUBLISHED,Tools", "GONE,999,Old,RETIRED,UNPUBLISHED,Tools"].join("\n");
    salsify.A1 = { [P.itemId]: "111", [P.itemName]: "Wrench", [P.status]: "ACTIVE - PUBLISHED", [P.category]: "Tools" };
    salsify.A2 = { [P.itemName]: "Old socket name", [P.category]: "Hardware" };
    salsify.A3 = {};
  });

  afterAll(async () => {
    await prisma.walmartItemRun.deleteMany({});
    await prisma.walmartItemSync.deleteMany({});
    await setSetting("walmartItemSync", SETTING_DEFAULTS.walmartItemSync);
    await setSetting("walmartComms", SETTING_DEFAULTS.walmartComms);
  });

  it("previews from an upload: lists changes, writes nothing", async () => {
    const r = await run({ upload: true });
    expect(r).toMatchObject({ status: "DONE", mode: "PREVIEW", source: "upload", rows: 4, changed: 2, unchanged: 1, missing: 1, failed: 0 });
    expect(writes).toEqual([]);
    expect(report.calls).toEqual([]);
    const a2 = r.changes.find((c) => c.sku === "A2")!;
    expect(a2.status).toBe("PREVIEW");
    // blank Lagtime Category: the category is left alone
    expect(a2.after).toEqual({ itemId: "222", itemName: "Socket", status: "ARCHIVED - UNPUBLISHED" });
    expect(a2.before).toEqual({ itemId: "", itemName: "Old socket name", status: "" });
    expect(r.changes.find((c) => c.sku === "GONE")).toMatchObject({ status: "MISSING" });
  });

  it("goes live with a recent Walmart report: one write per product, only changed values", async () => {
    await mode("LIVE");
    report.recent = { requestId: "req-ready", status: "READY" };
    const r = await run();
    expect(report.calls).toEqual(["find", "download:req-ready"]);
    expect(r).toMatchObject({ status: "DONE", mode: "LIVE", source: "report", reportRequestId: "req-ready", changed: 2, missing: 1 });
    expect(writes.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "A2", props: { [P.itemId]: "222", [P.itemName]: "Socket", [P.status]: "ARCHIVED - UNPUBLISHED" } },
      { id: "A3", props: { [P.itemId]: "333", [P.itemName]: "Level", [P.status]: "ACTIVE - PUBLISHED", [P.category]: "Tools" } },
    ]);
    expect(salsify.A2[P.category]).toBe("Hardware");
  });

  it("skips unchanged items on the next run, and checks every product when asked", async () => {
    let r = await run();
    expect(r).toMatchObject({ unchanged: 3, changed: 0, missing: 1 });
    expect(reads).toEqual(["GONE"]);
    r = await run({ full: true });
    expect(reads.sort()).toEqual(["A1", "A2", "A3", "GONE"]);
    expect(writes).toEqual([]);
  });

  it("asks for a new report and waits for it", async () => {
    report.recent = null;
    report.statuses = ["INPROGRESS", "INPROGRESS", "READY"];
    const seen: string[] = [];
    const r = await run({
      wait: async () => {
        const row = await prisma.walmartItemRun.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
        seen.push(`${row.status}:${row.reportRequestId}`);
      },
    });
    expect(report.calls).toEqual(["find", "request", "status:req-new", "status:req-new", "status:req-new", "download:req-new"]);
    expect(seen).toEqual(["WAITING_REPORT:req-new", "WAITING_REPORT:req-new", "WAITING_REPORT:req-new"]);
    expect(r.status).toBe("DONE");
  });

  it("can be stopped while it waits, and fails clearly when Walmart reports an error", async () => {
    report.statuses = ["INPROGRESS", "INPROGRESS"];
    const r = await run({
      wait: async () => {
        const row = await prisma.walmartItemRun.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
        await stopItemSyncRun(row.id, { id: null, email: "boss@example.com" });
      },
    });
    expect(r).toMatchObject({ status: "FAILED", stopRequestedBy: "boss@example.com" });
    expect(r.error).toMatch(/Stopped by boss@example.com while waiting/);
    expect(report.calls).not.toContain("download:req-new");

    report.statuses = ["ERROR"];
    const failed = await run();
    expect(failed.status).toBe("FAILED");
    expect(failed.error).toMatch(/couldn't generate the Item report/);
  });

  it("refuses a second run while one is in progress", async () => {
    const active = await prisma.walmartItemRun.create({ data: { mode: "PREVIEW", trigger: "manual", source: "report", status: "WAITING_REPORT", reportRequestId: "x" } });
    await expect(run()).rejects.toThrow(/already in progress/);
    await prisma.walmartItemRun.delete({ where: { id: active.id } });
  });
});
