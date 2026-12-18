import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const enabled = !!process.env.TEST_DATABASE_URL;

// A stand-in store: products, and the calls made to it.
type Node = { id: string; title: string; status: string; skus: string[]; channels: number; prices?: string[] };
const shop = { products: [] as Node[], published: [] as { id: string; input: { publicationId: string }[] }[], deleted: [] as string[], drafted: [] as string[], draftFails: null as string | null };
const node = (n: Node) => ({
  id: n.id,
  title: n.title,
  status: n.status,
  variants: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: n.skus.map((sku, i) => ({ sku, price: n.prices?.[i] ?? "9.99" })) },
  resourcePublicationsV2: { nodes: Array.from({ length: n.channels }, () => ({ publication: { id: "gid://shopify/Publication/9" } })) },
});
vi.mock("@/lib/shopify/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/shopify/client")>()),
  adminGraphql: vi.fn(async (_conn: unknown, query: string, vars: Record<string, unknown>) => {
    if (query.includes("publishablePublish")) {
      shop.published.push({ id: vars.id as string, input: vars.input as { publicationId: string }[] });
      return { publishablePublish: { userErrors: [] } };
    }
    if (query.includes("productUpdate")) {
      const input = vars.product as { id: string; status: string };
      if (shop.draftFails === input.id) return { productUpdate: { product: null, userErrors: [{ field: ["status"], message: "Product is locked" }] } };
      shop.drafted.push(input.id);
      const p = shop.products.find((x) => x.id === input.id)!;
      p.status = input.status;
      return { productUpdate: { product: { id: p.id, status: p.status }, userErrors: [] } };
    }
    if (query.includes("productDelete")) {
      events.push(`delete ${vars.id}`);
      shop.deleted.push(vars.id as string);
      shop.products = shop.products.filter((p) => p.id !== vars.id);
      return { productDelete: { deletedProductId: vars.id, userErrors: [] } };
    }
    if (query.includes("products(first")) return { products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: shop.products.map(node) } };
    if (query.includes("product(id")) {
      const p = shop.products.find((x) => x.id === vars.id);
      if (!p) return { product: null };
      if (query.includes("handle"))
        return {
          product: {
            id: p.id, title: p.title, handle: p.title.toLowerCase(), status: p.status, vendor: "V", productType: "", tags: ["t"], createdAt: "2026-01-01", updatedAt: "2026-02-01",
            variants: { nodes: p.skus.map((sku, i) => ({ id: `${p.id}/v${i}`, title: "Default", sku, barcode: null, price: "9.99", compareAtPrice: null, selectedOptions: [] })) },
            media: { nodes: [{ image: { url: "https://cdn/x.jpg", altText: null } }] },
          },
        };
      return { product: node(p) };
    }
    throw new Error(`unexpected query ${query.slice(0, 40)}`);
  }),
}));
const salsify: Record<string, string> = {};
const events: string[] = [];
const salsifyWrite = { fail: null as string | null, dataType: "enumerated" as string | null };
const onSalsifyRead = { fn: null as null | ((sku: string) => Promise<void>) };
vi.mock("@/lib/salsify", async (orig) => ({
  ...(await orig<typeof import("@/lib/salsify")>()),
  readSalsifyValues: vi.fn(async (_k: string, _o: string, sku: string) => {
    await onSalsifyRead.fn?.(sku);
    return sku in salsify ? [salsify[sku]] : null;
  }),
  // D1 and D2 are variants of family D12; its parent record is D12P
  readSalsifyRecord: vi.fn(async (_k: string, _o: string, id: string) => {
    if (id === "D12P") return { "salsify:id": id, "Inventory Status": ["Parent"], "Display on Website": true };
    if (!(id in salsify)) return null;
    return { "salsify:id": id, "Inventory Status": salsify[id], "Display on Website": true, ...(id === "D1" || id === "D2" ? { "Parent ID": "D12" } : {}) };
  }),
  searchSalsifyRecords: vi.fn(async () => [
    { "salsify:id": "D1", "Inventory Status": "Discontinued", "Parent ID": "D12" },
    { "salsify:id": "D2", "Inventory Status": "Discontinued", "Parent ID": "D12" },
    { "salsify:id": "D12P", "Inventory Status": ["Parent"], "Parent ID": "D12" },
  ]),
  getSalsifyProperty: vi.fn(async (_k: string, _o: string, id: string) => (salsifyWrite.dataType ? { id, name: id, dataType: salsifyWrite.dataType, multiValued: false } : null)),
  updateSalsifyProperties: vi.fn(async (_k: string, _o: string, sku: string, props: Record<string, unknown>) => {
    if (salsifyWrite.fail === sku) throw new Error("The Salsify key can't edit product " + sku);
    events.push(`salsify ${sku} ${JSON.stringify(props)}`);
  }),
}));
const mail = { sent: [] as { to: { email: string }[]; replyTo?: { email: string }[]; subject: string; html: string }[], fail: null as string | null, configured: true };
vi.mock("@/lib/graph-mail", async (orig) => ({
  ...(await orig<typeof import("@/lib/graph-mail")>()),
  resolveGraphConfig: vi.fn(async () => (mail.configured ? { tenantId: "t", clientId: "c", clientSecret: "s", senderAddress: "portal@x.com", senderName: "Portal" } : null)),
  sendGraphMail: vi.fn(async (_cfg: unknown, m: (typeof mail.sent)[number]) => {
    if (mail.fail) throw new Error(mail.fail);
    mail.sent.push(m);
  }),
}));
vi.mock("@/lib/user-credentials", async (orig) => ({ ...(await orig<typeof import("@/lib/user-credentials")>()), getUserSecret: vi.fn(async () => "salsify-key") }));

describe.skipIf(!enabled)("Shopify Listing Manager (database)", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { setSetting } = await import("@/lib/settings");
  const { runListingStore, releaseHeld, stopListingRun, failStalledListingRuns, STALL_MS } = await import("@/lib/shopify-listings/runner");
  const actor = { id: null, email: "tester" };
  let storeId = "";

  beforeEach(async () => {
    await prisma.listingChange.deleteMany();
    await prisma.listingRun.deleteMany();
    await prisma.listingStore.deleteMany();
    await prisma.listingExclusion.deleteMany();
    await prisma.listingExclusion.create({ data: { sku: "EX1" } });
    const user = await prisma.user.findFirst();
    await setSetting("shopifyListings", { salsify: { orgId: "org", listId: "", keyUserId: user?.id ?? "u", property: "Inventory Status", discontinuedValue: "Discontinued", hideOnDelete: true, hideProperty: "Display on Website", hideValue: "No", parentIdProperty: "Parent ID", parentSuffix: "P" }, notify: { enabled: true, zeroPrice: true, to: ["ecommerce@jsproducts.com"], replyTo: "jbrulotte@jsproducts.com" } });
    storeId = (
      await prisma.listingStore.create({
        data: { name: "Test", shopDomain: "test.myshopify.com", authType: "ACCESS_TOKEN", encAccessToken: "x", channelIds: ["gid://shopify/Publication/1", "gid://shopify/Publication/2"], channelNames: ["Online Store", "Shop"], maxDeletesPerRun: 1 },
      })
    ).id;
    shop.published = [];
    shop.deleted = [];
    shop.drafted = [];
    shop.draftFails = null;
    onSalsifyRead.fn = null;
    events.length = 0;
    salsifyWrite.fail = null;
    salsifyWrite.dataType = "enumerated";
    mail.sent = [];
    mail.fail = null;
    mail.configured = true;
    shop.products = [
      { id: "gid://shopify/Product/1", title: "Hidden", status: "ACTIVE", skus: ["A1"], channels: 0 },
      { id: "gid://shopify/Product/2", title: "Listed", status: "ACTIVE", skus: ["A2"], channels: 2 },
      { id: "gid://shopify/Product/3", title: "Gone", status: "DRAFT", skus: ["D1", "D2"], channels: 0 },
      { id: "gid://shopify/Product/4", title: "Half", status: "DRAFT", skus: ["D3", "D4"], channels: 0 },
      { id: "gid://shopify/Product/5", title: "Kept", status: "DRAFT", skus: ["ex1"], channels: 0 },
      { id: "gid://shopify/Product/6", title: "Gone too", status: "DRAFT", skus: ["D5"], channels: 0 },
      { id: "gid://shopify/Product/7", title: "Unknown", status: "DRAFT", skus: ["D7"], channels: 0 },
    ];
    Object.assign(salsify, { D1: "Discontinued", D2: "Discontinued", D3: "Discontinued", D4: "Active", EX1: "Discontinued", ex1: "Discontinued", D5: "Discontinued" });
  });
  afterAll(async () => {
    await prisma.listingChange.deleteMany();
    await prisma.listingRun.deleteMany();
    await prisma.listingStore.deleteMany();
    await prisma.listingExclusion.deleteMany();
  });

  it("preview records what would change and changes nothing", async () => {
    const runId = await runListingStore(storeId, { actor, trigger: "manual" });
    const run = await prisma.listingRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ status: "DONE", mode: "PREVIEW", scanned: 7, published: 0, deleted: 0, held: 1, excluded: 1, phase: null, progress: null });
    expect(shop.published).toEqual([]);
    expect(shop.deleted).toEqual([]);
    const changes = await prisma.listingChange.findMany({ where: { runId }, orderBy: { productId: "asc" } });
    expect(changes.map((c) => [c.title, c.action, c.status])).toEqual([
      ["Hidden", "PUBLISH", "PREVIEW"],
      ["Gone", "DELETE", "PREVIEW"],
      ["Kept", "DELETE", "SKIPPED_EXCLUDED"],
      ["Gone too", "DELETE", "HELD_CAP"],
    ]);
  });

  it("live publishes, deletes up to the cap with a snapshot, and releases the rest", async () => {
    await prisma.listingStore.update({ where: { id: storeId }, data: { mode: "LIVE" } });
    const runId = await runListingStore(storeId, { actor, trigger: "manual" });
    expect(await prisma.listingRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: "DONE", published: 1, deleted: 1, held: 1, failed: 0 });
    expect(shop.published).toEqual([{ id: "gid://shopify/Product/1", input: [{ publicationId: "gid://shopify/Publication/1" }, { publicationId: "gid://shopify/Publication/2" }] }]);
    expect(shop.deleted).toEqual(["gid://shopify/Product/3"]);
    // Salsify is updated for every SKU before the product is deleted
    expect(events).toEqual([
      'salsify D1 {"Display on Website":"No"}',
      'salsify D2 {"Display on Website":"No"}',
      'salsify D12P {"Display on Website":"No"}', // the variants' parent record
      "delete gid://shopify/Product/3",
    ]);
    const del = await prisma.listingChange.findFirstOrThrow({ where: { runId, status: "DONE", action: "DELETE" } });
    expect(del.snapshot).toMatchObject({ title: "Gone", handle: "gone", variants: [{ sku: "D1" }, { sku: "D2" }], images: [{ url: "https://cdn/x.jpg" }], salsify: { property: "Display on Website", previous: { D1: ["true"], D2: ["true"] }, parents: [{ id: "D12P", status: "hidden", previous: ["true"] }] } });
    expect(del.detail).toMatch(/Display on Website set to No in Salsify \(2 SKUs and parent D12P\)/);
    expect(await prisma.auditLog.count({ where: { action: "shopify_listings.deleted", targetId: storeId } })).toBeGreaterThanOrEqual(1);

    // releasing re-checks each held product: still a draft, every SKU discontinued, not excluded
    expect(await releaseHeld(runId, actor)).toEqual({ deleted: 1, failed: 0, skipped: 0 });
    expect(shop.deleted).toEqual(["gid://shopify/Product/3", "gid://shopify/Product/6"]);
    expect(await prisma.listingChange.count({ where: { runId, status: "HELD_CAP" } })).toBe(0);
  });

  it("a live run over the cap emails the recipients a link to its held products", async () => {
    await prisma.listingStore.update({ where: { id: storeId }, data: { mode: "LIVE" } });
    const runId = await runListingStore(storeId, { actor, trigger: "manual" });
    expect(mail.sent).toHaveLength(1);
    const m = mail.sent[0];
    expect(m.to).toEqual([{ email: "ecommerce@jsproducts.com" }]);
    expect(m.replyTo).toEqual([{ email: "jbrulotte@jsproducts.com" }]);
    expect(m.subject).toBe("Action needed: 1 product held on Test (deletion cap 1)");
    expect(m.html).toContain(`/tools/shopify-listings/log?run=${runId}&amp;status=HELD_CAP`);
    expect(m.html).toContain("Gone too");
    expect(await prisma.auditLog.count({ where: { action: "shopify_listings.held_notified", success: true, targetId: storeId } })).toBe(1);
    expect((await prisma.listingRun.findUniqueOrThrow({ where: { id: runId } })).error).toBeNull();
  });

  it("no email from a preview, with notifications off, or under the cap", async () => {
    await runListingStore(storeId, { actor, trigger: "manual" }); // preview holds one, but nothing waits on anyone
    await prisma.listingStore.update({ where: { id: storeId }, data: { mode: "LIVE", maxDeletesPerRun: 5 } });
    await runListingStore(storeId, { actor, trigger: "manual" }); // under the cap
    expect(mail.sent).toEqual([]);
    await prisma.listingStore.update({ where: { id: storeId }, data: { maxDeletesPerRun: 0 } });
    shop.products.push({ id: "gid://shopify/Product/8", title: "Later", status: "DRAFT", skus: ["D5"], channels: 0 });
    const { getSetting } = await import("@/lib/settings");
    await setSetting("shopifyListings", { ...(await getSetting("shopifyListings")), notify: { enabled: false, zeroPrice: true, to: ["ecommerce@jsproducts.com"], replyTo: "" } });
    const runId = await runListingStore(storeId, { actor, trigger: "manual" });
    expect((await prisma.listingRun.findUniqueOrThrow({ where: { id: runId } })).held).toBe(1);
    expect(mail.sent).toEqual([]);
  });

  it("an email that can't be sent leaves the run done, with a note", async () => {
    await prisma.listingStore.update({ where: { id: storeId }, data: { mode: "LIVE" } });
    mail.fail = "Graph said no";
    const runId = await runListingStore(storeId, { actor, trigger: "manual" });
    const run = await prisma.listingRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ status: "DONE", deleted: 1, held: 1 });
    expect(run.error).toMatch(/Couldn't send the held-products email: Graph said no/);
    expect(await prisma.auditLog.count({ where: { action: "shopify_listings.held_notified", success: false, targetId: storeId } })).toBe(1);
  });

  it("a Salsify failure leaves every draft alone", async () => {
    await prisma.listingStore.update({ where: { id: storeId }, data: { mode: "LIVE" } });
    await setSetting("shopifyListings", { salsify: { orgId: "", listId: "", keyUserId: "u", property: "Inventory Status", discontinuedValue: "Discontinued", hideOnDelete: true, hideProperty: "Display on Website", hideValue: "No", parentIdProperty: "Parent ID", parentSuffix: "P" } });
    const runId = await runListingStore(storeId, { actor, trigger: "manual" });
    const run = await prisma.listingRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ status: "DONE", published: 1, deleted: 0 });
    expect(run.error).toMatch(/Salsify.*No draft products were deleted/);
    expect(shop.deleted).toEqual([]);
  });

  it("Stop ends a run at its next check; changes before then stay", async () => {
    await prisma.listingStore.update({ where: { id: storeId }, data: { mode: "LIVE" } });
    onSalsifyRead.fn = async () => {
      const running = await prisma.listingRun.findFirstOrThrow({ where: { status: "RUNNING" } });
      expect(running.phase).toBe("Checking Salsify");
      if (!running.stopRequestedBy) await stopListingRun(running.id, { id: null, email: "stopper" });
    };
    const runId = await runListingStore(storeId, { actor, trigger: "manual" });
    const run = await prisma.listingRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe("FAILED");
    expect(run.error).toMatch(/^Stopped by stopper/);
    expect(shop.published).toEqual([]);
    expect(shop.deleted).toEqual([]);
    expect(await prisma.auditLog.count({ where: { action: "shopify_listings.run_stopped", targetId: storeId } })).toBeGreaterThanOrEqual(1);
  });

  it("a run that stopped responding no longer blocks the store", async () => {
    const old = new Date(Date.now() - STALL_MS - 60_000);
    const stale = await prisma.listingRun.create({ data: { storeId, mode: "PREVIEW", trigger: "manual", createdAt: old, updatedAt: old } });
    const fresh = await prisma.listingRun.create({ data: { storeId, mode: "PREVIEW", trigger: "manual" } });
    expect(await failStalledListingRuns()).toBe(1);
    expect(await prisma.listingRun.findUniqueOrThrow({ where: { id: stale.id } })).toMatchObject({ status: "FAILED", error: expect.stringMatching(/Stopped responding/) });
    expect((await prisma.listingRun.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe("RUNNING");
    // Stop on a run that's still responding only asks it to stop
    expect(await stopListingRun(fresh.id, actor)).toEqual({ stopped: false });
    expect((await prisma.listingRun.findUniqueOrThrow({ where: { id: fresh.id } })).stopRequestedBy).toBe("tester");
  });

  it("a product whose SKUs can't all be updated in Salsify isn't deleted", async () => {
    await prisma.listingStore.update({ where: { id: storeId }, data: { mode: "LIVE", maxDeletesPerRun: 5 } });
    salsifyWrite.fail = "D12P"; // the parent record can't be updated
    salsifyWrite.dataType = "boolean";
    const runId = await runListingStore(storeId, { actor, trigger: "manual" });
    expect(shop.deleted).toEqual(["gid://shopify/Product/6"]);
    expect(events).toContain('salsify D5 {"Display on Website":false}'); // a yes/no property is set to false
    const failed = await prisma.listingChange.findFirstOrThrow({ where: { runId, productId: "gid://shopify/Product/3" } });
    expect(failed.status).toBe("FAILED");
    expect(failed.error).toMatch(/Not deleted: Salsify couldn't be updated \(parent D12P:/);
  });

  it("preview and the switch turned off don't write to Salsify", async () => {
    await runListingStore(storeId, { actor, trigger: "manual" });
    expect(events).toEqual([]);
    expect((await prisma.listingChange.findFirstOrThrow({ where: { productId: "gid://shopify/Product/3" } })).detail).toMatch(/set Display on Website to No in Salsify/);
    await prisma.listingStore.update({ where: { id: storeId }, data: { mode: "LIVE" } });
    await setSetting("shopifyListings", { salsify: { orgId: "org", listId: "", keyUserId: "u", property: "Inventory Status", discontinuedValue: "Discontinued", hideOnDelete: false, hideProperty: "Display on Website", hideValue: "No", parentIdProperty: "Parent ID", parentSuffix: "P" } });
    await runListingStore(storeId, { actor, trigger: "manual" });
    expect(events).toEqual(["delete gid://shopify/Product/3"]);
  });

  describe("active products priced $0.00", () => {
    const zero = () => {
      // a $0.00 variant on a product not on any channel, one on channels, and an excluded one
      shop.products.push(
        { id: "gid://shopify/Product/10", title: "Free size", status: "ACTIVE", skus: ["Z1", "Z2"], prices: ["19.99", "0.00"], channels: 0 },
        { id: "gid://shopify/Product/11", title: "Free listed", status: "ACTIVE", skus: ["Z3"], prices: ["0"], channels: 2 },
        { id: "gid://shopify/Product/12", title: "Free excluded", status: "ACTIVE", skus: ["EX1"], prices: ["0.00"], channels: 2 },
        { id: "gid://shopify/Product/13", title: "Draft at zero", status: "DRAFT", skus: ["Z4"], prices: ["0.00"], channels: 0 },
      );
    };

    it("preview records the move to Draft and changes nothing", async () => {
      zero();
      const runId = await runListingStore(storeId, { actor, trigger: "manual" });
      expect(shop.drafted).toEqual([]);
      const rows = await prisma.listingChange.findMany({ where: { runId, action: "DRAFT" }, orderBy: { productId: "asc" } });
      expect(rows.map((c) => [c.title, c.status, c.detail])).toEqual([
        ["Free size", "PREVIEW", "Would move to Draft: $0.00 price on Z2"],
        ["Free listed", "PREVIEW", "Would move to Draft: $0.00 price on Z3"],
        ["Free excluded", "SKIPPED_EXCLUDED", "A SKU is on the exclusion list"],
      ]);
      // not added to channels while it's $0.00, and a $0.00 draft is left alone
      expect(await prisma.listingChange.count({ where: { runId, productId: "gid://shopify/Product/10", action: "PUBLISH" } })).toBe(0);
      expect(await prisma.listingChange.count({ where: { runId, productId: "gid://shopify/Product/13" } })).toBe(0);
      expect(mail.sent).toEqual([]);
    });

    it("live moves them to Draft, logs an error and emails the recipients", async () => {
      zero();
      await prisma.listingStore.update({ where: { id: storeId }, data: { mode: "LIVE", maxDeletesPerRun: 5 } });
      const runId = await runListingStore(storeId, { actor, trigger: "manual" });
      expect(shop.drafted).toEqual(["gid://shopify/Product/10", "gid://shopify/Product/11"]);
      expect(shop.published.map((x) => x.id)).toEqual(["gid://shopify/Product/1"]);
      expect(await prisma.listingRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: "DONE", drafted: 2, failed: 0, error: null });
      const row = await prisma.listingChange.findFirstOrThrow({ where: { runId, productId: "gid://shopify/Product/10" } });
      expect(row).toMatchObject({ action: "DRAFT", status: "ZERO_PRICE", detail: "Moved to Draft" });
      expect(row.error).toMatch(/^\$0\.00 price on Z2\./);
      expect(await prisma.auditLog.count({ where: { action: "shopify_listings.zero_price_drafted", success: true, targetId: storeId } })).toBe(2);
      expect(mail.sent).toHaveLength(1);
      const m = mail.sent[0];
      expect(m.subject).toBe("Action needed: 2 products priced $0.00 moved to Draft on Test");
      expect(m.to).toEqual([{ email: "ecommerce@jsproducts.com" }]);
      expect(m.html).toContain(`/tools/shopify-listings/log?run=${runId}&amp;status=ZERO_PRICE`);
      expect(m.html).toContain("https://test.myshopify.com/admin/products/10");
      expect(m.html).toContain('href="https://app.salsify.com/app/orgs/org/products/Z2"'); // the $0.00 SKU's Salsify record
      expect(m.html).toContain("Free listed");
      expect(await prisma.auditLog.count({ where: { action: "shopify_listings.zero_price_notified", success: true, targetId: storeId } })).toBe(1);
      // next run: they're drafts now, so nothing more happens to them
      mail.sent = [];
      const next = await runListingStore(storeId, { actor, trigger: "manual" });
      expect(await prisma.listingChange.count({ where: { runId: next, action: "DRAFT" } })).toBe(1); // only the excluded one is noted
      expect(mail.sent).toEqual([]);
    });

    it("a product Shopify won't change fails with the reason, and the email can be turned off", async () => {
      zero();
      shop.draftFails = "gid://shopify/Product/11";
      await prisma.listingStore.update({ where: { id: storeId }, data: { mode: "LIVE", maxDeletesPerRun: 5 } });
      const { getSetting } = await import("@/lib/settings");
      await setSetting("shopifyListings", { ...(await getSetting("shopifyListings")), notify: { enabled: true, zeroPrice: false, to: ["ecommerce@jsproducts.com"], replyTo: "" } });
      const runId = await runListingStore(storeId, { actor, trigger: "manual" });
      const run = await prisma.listingRun.findUniqueOrThrow({ where: { id: runId } });
      expect(run).toMatchObject({ drafted: 1, failed: 1 });
      expect(run.error).toMatch(/1 product\(s\) priced \$0\.00 couldn't be moved to Draft/);
      expect(await prisma.listingChange.findFirstOrThrow({ where: { runId, productId: "gid://shopify/Product/11" } })).toMatchObject({ action: "DRAFT", status: "FAILED", error: "Product is locked" });
      expect(mail.sent).toEqual([]);
    });
  });
});
