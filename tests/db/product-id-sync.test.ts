import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Product ID Sync (Shopify Listing Manager) against a stand-in Shopify store and Salsify: preview records what would be written and writes
// nothing; live writes prefix|ID next to other stores' values; the next run reads only what changed.
const enabled = !!process.env.TEST_DATABASE_URL;

type Product = { id: number; title: string; variants: [number, string][] };
const shop: { products: Product[] } = { products: [] };
vi.mock("@/lib/shopify/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/shopify/client")>()),
  adminGraphql: vi.fn(async (_conn: unknown, query: string) => {
    if (!query.includes("products(first")) throw new Error(`unexpected query ${query.slice(0, 40)}`);
    return {
      products: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: shop.products.map((p) => ({ id: `gid://shopify/Product/${p.id}`, title: p.title, variants: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: p.variants.map(([v, sku]) => ({ id: `gid://shopify/ProductVariant/${v}`, sku })) } })),
      },
    };
  }),
}));

const PROP = "Shopify Product ID";
const salsify: Record<string, Record<string, unknown>> = {};
const reads: string[] = [];
const writes: string[] = [];
const property = { multiValued: true as boolean | null };
vi.mock("@/lib/salsify", async (orig) => ({
  ...(await orig<typeof import("@/lib/salsify")>()),
  getSalsifyProperty: vi.fn(async (_k: string, _o: string, id: string) => ({ id, name: id, dataType: "string", multiValued: property.multiValued })),
  readSalsifyRecord: vi.fn(async (_k: string, _o: string, id: string) => {
    reads.push(id);
    return salsify[id] ? { "salsify:id": id, ...salsify[id] } : null;
  }),
  updateSalsifyProperties: vi.fn(async (_k: string, _o: string, id: string, props: Record<string, unknown>) => {
    writes.push(id);
    Object.assign(salsify[id], props);
  }),
}));
vi.mock("@/lib/user-credentials", async (orig) => ({ ...(await orig<typeof import("@/lib/user-credentials")>()), getUserSecret: vi.fn(async () => "salsify-key") }));

describe.skipIf(!enabled)("Product ID Sync (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { setSetting } = await import("@/lib/settings");
  const { runProductIdStore } = await import("@/lib/shopify-listings/product-ids/runner");
  const actor = { id: null, email: "tester@example.com" };
  let storeId = "";

  const run = async (opts: { full?: boolean } = {}) => {
    reads.length = 0;
    writes.length = 0;
    const id = await runProductIdStore(storeId, { actor, trigger: "manual", ...opts });
    return prisma.productIdRun.findUniqueOrThrow({ where: { id }, include: { changes: { orderBy: [{ record: "asc" }, { status: "asc" }] } } });
  };
  const ids = (id: string) => salsify[id][PROP];

  beforeAll(async () => {
    await prisma.listingStore.deleteMany({});
    // the Listing Manager's Salsify settings; Product ID Sync's own property
    const listings = (await import("@/lib/settings")).SETTING_DEFAULTS.shopifyListings;
    await setSetting("shopifyListings", { salsify: { ...listings.salsify, orgId: "org-1", keyUserId: "someone", parentIdProperty: "Parent ID", parentSuffix: "P" } });
    await setSetting("productIdSync", { property: PROP });
    // listing runs off: Product ID Sync runs on its own switch
    const store = await prisma.listingStore.create({ data: { name: "Spyder", shopDomain: "spyder.myshopify.com", authType: "ACCESS_TOKEN", encAccessToken: "x", enabled: false, idPrefix: "Spyder.com", idSyncEnabled: true } });
    storeId = store.id;
    shop.products = [
      { id: 101, title: "Saw blade", variants: [[1001, "S1"]] },
      { id: 102, title: "Drill bit set", variants: [[2001, "V1"], [2002, "V2"]] },
      { id: 103, title: "Level", variants: [[3001, "DUP"]] },
      { id: 104, title: "Level (copy)", variants: [[4001, "DUP"]] },
      { id: 105, title: "Old thing", variants: [[5001, "GONE"]] },
    ];
    Object.assign(salsify, {
      S1: { [PROP]: ["Steelman.com|9"] },
      V1: { "Parent ID": "FAM" },
      V2: { "Parent ID": "FAM", [PROP]: "Spyder.com|old" },
      FAMP: {},
      DUP: {},
    });
  });
  afterAll(async () => {
    await prisma.listingStore.deleteMany({});
    await prisma.auditLog.deleteMany({ where: { action: { startsWith: "shopify_listings.product_ids." } } });
  });

  it("previews what it would write, and writes nothing", async () => {
    const r = await run();
    expect(r.status).toBe("DONE");
    expect(r.mode).toBe("PREVIEW");
    expect(writes).toEqual([]);
    expect(r.changes.map((c) => [c.record, c.kind, c.status, c.after])).toEqual([
      ["DUP", "standalone", "PREVIEW", "Spyder.com|103"],
      ["DUP", "variant", "CONFLICT", null],
      ["FAMP", "parent", "PREVIEW", "Spyder.com|102"],
      ["GONE", "standalone", "MISSING", null],
      ["S1", "standalone", "PREVIEW", "Spyder.com|101"],
      ["V1", "variant", "PREVIEW", "Spyder.com|2001"],
      ["V2", "variant", "PREVIEW", "Spyder.com|2002"],
    ]);
    expect(r.changes.find((c) => c.status === "CONFLICT")?.detail).toContain("103");
    expect(r).toMatchObject({ products: 5, records: 6, written: 0, missing: 1, conflicts: 1, failed: 0 });
  });

  it("live: writes each store value next to other stores' values", async () => {
    await prisma.listingStore.update({ where: { id: storeId }, data: { idSyncMode: "LIVE" } });
    const r = await run();
    expect(r).toMatchObject({ status: "DONE", mode: "LIVE", written: 5, unchanged: 0 });
    expect(ids("S1")).toEqual(["Steelman.com|9", "Spyder.com|101"]);
    expect(ids("V1")).toEqual(["Spyder.com|2001"]);
    expect(ids("V2")).toEqual(["Spyder.com|2002"]); // the old value replaced
    expect(ids("FAMP")).toEqual(["Spyder.com|102"]);
    expect(r.changes.find((c) => c.record === "V2")?.before).toEqual(["Spyder.com|old"]);
    expect(await prisma.auditLog.count({ where: { action: "shopify_listings.product_ids.run_finished" } })).toBe(2);
  });

  it("the next run reads only what changed in Shopify", async () => {
    let r = await run();
    expect(reads).toEqual(["GONE"]); // never found, so not remembered
    expect(writes).toEqual([]);
    expect(r).toMatchObject({ written: 0, unchanged: 5 });

    shop.products[1].variants[1] = [2003, "V2"]; // the variant was recreated in Shopify
    r = await run();
    expect(reads.sort()).toEqual(["GONE", "V2"]);
    expect(writes).toEqual(["V2"]);
    expect(ids("V2")).toEqual(["Spyder.com|2003"]);

    // every record: all read again, nothing to write
    r = await run({ full: true });
    expect(reads.length).toBe(6);
    expect(writes).toEqual([]);
  });

  it("needs a prefix and the sync on, and its own Live", async () => {
    await prisma.listingStore.update({ where: { id: storeId }, data: { idSyncMode: "PREVIEW" } });
    await expect(runProductIdStore(storeId, { actor, trigger: "manual", mode: "LIVE" })).rejects.toThrow("Product ID Sync is in preview");
    await prisma.listingStore.update({ where: { id: storeId }, data: { idSyncEnabled: false } });
    await expect(runProductIdStore(storeId, { actor, trigger: "manual" })).rejects.toThrow("turned off");
    await prisma.listingStore.update({ where: { id: storeId }, data: { idSyncEnabled: true, idSyncMode: "LIVE" } });
  });

  it("stops before reading Shopify when the property holds a single value", async () => {
    property.multiValued = false;
    const r = await run();
    property.multiValued = true;
    expect(r.status).toBe("FAILED");
    expect(r.error).toContain("multi-valued");
    expect(reads).toEqual([]);
  });
});
