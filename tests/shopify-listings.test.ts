import { describe, expect, it } from "vitest";
import { allDiscontinued, classify, isZeroPrice, normSku, type SalsifyStatuses, type ScannedProduct } from "@/lib/shopify-listings/classify";
import { defaultChannels } from "@/lib/shopify-listings/shopify";
import { listingStoreUpdateSchema } from "@/lib/shopify-listings/stores";

const p = (o: Partial<ScannedProduct>): ScannedProduct => ({ id: "gid://shopify/Product/1", title: "T", status: "ACTIVE", skus: ["A1"], onAnyChannel: false, ...o });
const st = (o: Record<string, string[] | null>): SalsifyStatuses => new Map(Object.entries(o));
const none = new Set<string>();

describe("listing rules", () => {
  it("Group 1: active and on no channel", () => {
    expect(classify(p({}), none, st({}), "Discontinued")).toEqual({ group: "publish", excluded: false });
    expect(classify(p({ onAnyChannel: true }), none, st({}), "Discontinued").group).toBeNull();
    // archived products are never touched
    expect(classify(p({ status: "ARCHIVED" }), none, st({}), "Discontinued").group).toBeNull();
  });
  it("Group 2: a draft whose every SKU is discontinued", () => {
    const d = p({ status: "DRAFT", skus: ["d1", " D2 "] });
    expect(classify(d, none, st({ D1: ["Discontinued"], D2: ["discontinued "] }), "Discontinued")).toEqual({ group: "delete", excluded: false });
    // one variant still active → kept
    expect(classify(d, none, st({ D1: ["Discontinued"], D2: ["Active"] }), "Discontinued")).toMatchObject({ group: null, reason: "D2: Active" });
    // a draft on no channel is not published
    expect(classify(p({ status: "DRAFT", skus: ["X"] }), none, st({ X: ["Active"] }), "Discontinued").group).toBeNull();
  });
  it("never deletes when Salsify can't confirm every SKU", () => {
    expect(allDiscontinued(["A"], st({ A: null }), "Discontinued")).toEqual({ ok: false, reason: "A: not in Salsify" });
    expect(allDiscontinued(["A"], st({}), "Discontinued")).toEqual({ ok: false, reason: "A: not checked in Salsify" });
    expect(allDiscontinued(["A"], st({ A: [] }), "Discontinued")).toEqual({ ok: false, reason: "A: no status" });
    expect(allDiscontinued(["A", ""], st({ A: ["Discontinued"] }), "Discontinued")).toEqual({ ok: false, reason: "A variant has no SKU" });
    expect(allDiscontinued([], st({}), "Discontinued").ok).toBe(false);
    // a multi-value property counts when one of its values matches
    expect(allDiscontinued(["A"], st({ A: ["Clearance", "Discontinued"] }), "discontinued").ok).toBe(true);
  });
  it("excludes a product when any of its SKUs is on the list (case-insensitive)", () => {
    const ex = new Set([normSku("ab-1 ")]);
    expect(classify(p({ skus: ["AB-1", "AB-2"] }), ex, st({}), "Discontinued")).toEqual({ group: "publish", excluded: true });
    const d = p({ status: "DRAFT", skus: ["x", "Ab-1"] });
    expect(classify(d, ex, st({ X: ["Discontinued"], "AB-1": ["Discontinued"] }), "Discontinued")).toEqual({ group: "delete", excluded: true });
  });
  it("finds the four default channels by name", () => {
    const all = [
      { id: "gid://shopify/Publication/1", name: "Online Store" },
      { id: "gid://shopify/Publication/2", name: "Point of Sale" },
      { id: "gid://shopify/Publication/3", name: "Shop" },
      { id: "gid://shopify/Publication/4", name: "Facebook and Instagram" },
      { id: "gid://shopify/Publication/5", name: "Google & YouTube" },
    ];
    expect(defaultChannels(all).map((c) => c.id)).toEqual(["gid://shopify/Publication/1", "gid://shopify/Publication/4", "gid://shopify/Publication/3", "gid://shopify/Publication/5"]);
  });
  it("store settings: channel IDs must be sales channels", () => {
    expect(listingStoreUpdateSchema.safeParse({ channels: [{ id: "gid://shopify/Publication/12", name: "Shop" }] }).success).toBe(true);
    expect(listingStoreUpdateSchema.safeParse({ channels: [{ id: "gid://shopify/Product/12", name: "x" }] }).success).toBe(false);
    expect(listingStoreUpdateSchema.safeParse({ maxDeletesPerRun: -1 }).success).toBe(false);
  });

  it("an active product with any variant priced $0.00 goes to Draft, before being added to channels", () => {
    expect(isZeroPrice("0.00")).toBe(true);
    expect(isZeroPrice("0")).toBe(true);
    expect(isZeroPrice("0.01")).toBe(false);
    expect(isZeroPrice("")).toBe(false);
    expect(isZeroPrice(null)).toBe(false);
    expect(classify(p({ skus: ["A", "B"], prices: ["5.00", "0.00"] }), none, st({}), "Discontinued")).toEqual({ group: "draft", excluded: false, zeroSkus: ["B"] });
    expect(classify(p({ onAnyChannel: true, skus: ["A", ""], prices: ["0", "0"] }), none, st({}), "Discontinued")).toEqual({ group: "draft", excluded: false, zeroSkus: ["A", "(no SKU)"] });
    expect(classify(p({ prices: ["12.50"] }), none, st({}), "Discontinued").group).toBe("publish");
    expect(classify(p({ prices: undefined }), none, st({}), "Discontinued").group).toBe("publish");
    // drafts and archived products at $0.00 are left alone
    expect(classify(p({ status: "DRAFT", skus: ["X"], prices: ["0.00"] }), none, st({ X: ["Active"] }), "Discontinued").group).toBeNull();
    expect(classify(p({ status: "ARCHIVED", prices: ["0.00"] }), none, st({}), "Discontinued").group).toBeNull();
    expect(classify(p({ skus: ["AB-1"], prices: ["0.00"] }), new Set(["AB-1"]), st({}), "Discontinued")).toMatchObject({ group: "draft", excluded: true });
  });
});
