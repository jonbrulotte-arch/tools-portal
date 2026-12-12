import { describe, expect, it, vi } from "vitest";
import type { ScannedProduct } from "@/lib/shopify-listings/classify";
import type { ShopifyListingsSettings } from "@/lib/settings";

const salsify: Record<string, string> = {};
const calls: string[] = [];
vi.mock("@/lib/salsify", async (orig) => ({
  ...(await orig<typeof import("@/lib/salsify")>()),
  readSalsifyValues: vi.fn(async (_k: string, _o: string, sku: string) => {
    calls.push(sku);
    await new Promise((r) => setTimeout(r, 1));
    return sku in salsify ? [salsify[sku]] : null;
  }),
  readSalsifyRecord: vi.fn(async (_k: string, _o: string, id: string) => records[id] ?? null),
  searchSalsifyRecords: vi.fn(async (_k: string, _o: string, filter: string) => {
    searches.push(filter);
    const pid = /:'(.*)'$/.exec(filter)?.[1];
    return Object.values(records).filter((r) => r["Parent ID"] === pid);
  }),
  getSalsifyProperty: vi.fn(async (_k: string, _o: string, id: string) => props[id] ?? null),
  updateSalsifyProperties: vi.fn(async (_k: string, _o: string, sku: string, values: Record<string, unknown>) => {
    if (sku === "LOCKED" || sku === "LOCKP") throw new Error(`The Salsify key can't edit product ${sku}`);
    writes.push([sku, values]);
  }),
}));
const props: Record<string, { id: string; name: string; dataType: string; multiValued: boolean }> = {
  "Display on Website": { id: "Display on Website", name: "Display on Website", dataType: "enumerated", multiValued: false },
  "Web Flag": { id: "Web Flag", name: "Web Flag", dataType: "boolean", multiValued: false },
};
const writes: [string, Record<string, unknown>][] = [];
const searches: string[] = [];
// Salsify records for the hide tests: variants with a Parent ID, and parent records (Parent ID + "P")
const rec = (id: string, status: string | string[], parent?: string, display: unknown = true) => ({ "salsify:id": id, "Inventory Status": status, "Display on Website": display, ...(parent ? { "Parent ID": parent } : {}) });
const records: Record<string, Record<string, unknown>> = Object.fromEntries(
  [
    rec("H1", "Discontinued"),
    rec("H2", "Discontinued"),
    rec("LOCKED", "Discontinued"),
    rec("FAM-1", "Discontinued", "FAM"),
    rec("FAM-2", "Discontinued", "FAM"),
    rec("FAMP", ["Parent", "Discontinued"], "FAM"),
    rec("MIX-1", "Discontinued", "MIX"),
    rec("MIX-2", "Active", "MIX"),
    rec("MIXP", ["Parent"], "MIX"),
    rec("ORPH-1", "Discontinued", "ORPH"),
    rec("LOCK-1", "Discontinued", "LOCK"),
    rec("LOCKP", ["Parent"], "LOCK"),
  ].map((r) => [r["salsify:id"] as string, r]),
);

const { draftStatuses, pool, hideTarget, hideInSalsify } = await import("@/lib/shopify-listings/salsify");
const { channelName } = await import("@/lib/shopify-listings/shopify");

const settings = { schedule: {}, salsify: { orgId: "org", listId: "", keyUserId: "", property: "Inventory Status", discontinuedValue: "Discontinued", hideOnDelete: true, hideProperty: "Display on Website", hideValue: "No", parentIdProperty: "Parent ID", parentSuffix: "P" } } as unknown as ShopifyListingsSettings;
const draft = (id: string, skus: string[]): ScannedProduct => ({ id, title: id, status: "DRAFT", skus, onAnyChannel: false });

describe("Salsify look-ups for drafts", () => {
  it("stops at a product's first SKU that isn't discontinued, and reads each SKU once", async () => {
    Object.assign(salsify, { A: "Active", B: "Discontinued", C: "Discontinued", D: "Discontinued" });
    calls.length = 0;
    const progress: [number, number][] = [];
    const out = await draftStatuses(
      settings,
      "key",
      [
        draft("1", ["A", "B", "C"]), // A is active: B and C aren't needed for this product
        draft("2", ["B", "C"]),
        draft("3", ["C", "D"]),
        draft("4", ["X", "Y"]), // not in Salsify: Y isn't needed
        draft("5", ["E", ""]), // a variant without a SKU: never deleted, not looked up
        { ...draft("6", ["Z"]), status: "ACTIVE" }, // not a draft
      ],
      { onProgress: (d, t) => void progress.push([d, t]) },
    );
    expect(calls.sort()).toEqual(["A", "B", "C", "D", "X"]);
    expect(out.get("A")).toEqual(["Active"]);
    expect(out.get("X")).toBeNull();
    expect(out.has("Y")).toBe(false);
    expect(progress[0]).toEqual([0, 4]);
    expect(progress.at(-1)).toEqual([4, 4]);
  });

  it("a throwing progress callback stops the look-ups", async () => {
    calls.length = 0;
    const many = Array.from({ length: 50 }, (_, i) => draft(String(i), [`S${i}`]));
    await expect(draftStatuses(settings, "key", many, { onProgress: (d) => { if (d >= 3) throw new Error("stop"); } })).rejects.toThrow("stop");
    expect(calls.length).toBeLessThan(50);
  });

  it("pool runs everything, a few at a time", async () => {
    let active = 0;
    let peak = 0;
    const seen: number[] = [];
    await pool([1, 2, 3, 4, 5, 6, 7, 8, 9], 3, async (x) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 2));
      seen.push(x);
      active--;
    });
    expect(seen.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(peak).toBe(3);
  });
});

describe("sales channel names", () => {
  it("uses the channel's name, then its app's, then the catalog title", () => {
    const cat = { title: "Channel Catalog 83081658626 1072d100" };
    expect(channelName({ id: "p1", catalog: cat, channels: { nodes: [{ name: "Online Store", app: { title: "Online Store" } }] } })).toBe("Online Store");
    expect(channelName({ id: "p1", catalog: { ...cat, apps: { nodes: [{ title: "Google & YouTube" }] } }, channels: { nodes: [] } })).toBe("Google & YouTube");
    expect(channelName({ id: "p1", catalog: cat })).toBe(cat.title);
    expect(channelName({ id: "p1", catalog: null })).toBe("p1");
  });
});

describe("hiding a deleted product in Salsify", () => {
  const with_ = (hideProperty: string) => ({ ...settings, salsify: { ...settings.salsify, hideProperty } });
  const reset = () => {
    writes.length = 0;
    searches.length = 0;
  };
  it("writes the value to a text property, false to a yes/no one, and keeps the previous values", async () => {
    reset();
    const t = await hideTarget(settings, "key");
    expect(t).toEqual({ property: "Display on Website", value: "No", label: "Display on Website set to No" });
    expect(await hideInSalsify(settings, "key", t, ["H1", " H2 "])).toEqual({ previous: { H1: ["true"], H2: ["true"] }, parents: [] });
    expect(writes).toEqual([["H1", { "Display on Website": "No" }], ["H2", { "Display on Website": "No" }]]);
    expect(searches).toEqual([]); // no Parent ID: no parent work
    expect((await hideTarget(with_("Web Flag"), "key")).value).toBe(false);
  });
  it("sets the family's parent record when every variant is discontinued (one search per family)", async () => {
    reset();
    const t = await hideTarget(settings, "key");
    const r = await hideInSalsify(settings, "key", t, ["FAM-1", "FAM-2"]);
    expect(searches).toEqual(["='Parent ID':'FAM'"]);
    expect(writes.map((w) => w[0])).toEqual(["FAM-1", "FAM-2", "FAMP"]);
    expect(r.parents).toEqual([{ id: "FAMP", status: "hidden", previous: ["true"] }]);
  });
  it("leaves the parent alone when a family member is still active, or when there's no parent record", async () => {
    reset();
    const t = await hideTarget(settings, "key");
    const mix = await hideInSalsify(settings, "key", t, ["MIX-1"]);
    expect(writes.map((w) => w[0])).toEqual(["MIX-1"]);
    expect(mix.parents).toEqual([{ id: "MIXP", status: "skipped_active", note: "MIXP left on: MIX-2 is Active" }]);
    const orphan = await hideInSalsify(settings, "key", t, ["ORPH-1"]);
    expect(orphan.parents).toEqual([{ id: "ORPHP", status: "missing", note: "no parent record ORPHP in Salsify" }]);
  });
  it("a missing property, or a SKU or parent that can't be updated, is an error naming it", async () => {
    await expect(hideTarget(with_("Nope"), "key")).rejects.toThrow('Salsify has no property "Nope"');
    const t = await hideTarget(settings, "key");
    await expect(hideInSalsify(settings, "key", t, ["H1", "LOCKED"])).rejects.toThrow(/^LOCKED: .*can't edit/);
    await expect(hideInSalsify(settings, "key", t, ["MISSING"])).rejects.toThrow("MISSING: not in Salsify");
    await expect(hideInSalsify(settings, "key", t, ["LOCK-1"])).rejects.toThrow(/^parent LOCKP: .*can't edit/);
  });
});
