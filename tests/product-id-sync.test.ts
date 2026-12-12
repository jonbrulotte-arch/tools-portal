import { describe, expect, it } from "vitest";
import { mergeStoreValue, numericId, skuOwners, skuTarget, storeValue, type ShopifyProduct } from "@/lib/shopify-listings/product-ids/plan";

const product = (id: number, skus: [number, string][]): ShopifyProduct => ({ id: `gid://shopify/Product/${id}`, title: `Product ${id}`, variants: skus.map(([v, sku]) => ({ id: `gid://shopify/ProductVariant/${v}`, sku })) });

describe("Product ID Sync values", () => {
  it("formats prefix|numeric ID", () => {
    expect(numericId("gid://shopify/Product/8123456789")).toBe("8123456789");
    expect(storeValue(" SpyderProducts.com ", "8123")).toBe("SpyderProducts.com|8123");
  });

  it("replaces only the store's own value, in place, and keeps other stores'", () => {
    expect(mergeStoreValue([], "Spyder.com", "Spyder.com|1")).toEqual(["Spyder.com|1"]);
    expect(mergeStoreValue(["Steelman.com|9"], "Spyder.com", "Spyder.com|1")).toEqual(["Steelman.com|9", "Spyder.com|1"]);
    expect(mergeStoreValue(["spyder.com|0", "Steelman.com|9", "Spyder.com|5"], "Spyder.com", "Spyder.com|1")).toEqual(["Spyder.com|1", "Steelman.com|9"]);
    // a store whose prefix starts like another's isn't touched
    expect(mergeStoreValue(["Spyder.com.au|7"], "Spyder.com", "Spyder.com|1")).toEqual(["Spyder.com.au|7", "Spyder.com|1"]);
  });

  it("keeps a SKU on its first product and reports the others", () => {
    const a = product(1, [[11, "A"], [12, ""]]);
    const b = product(2, [[21, "a"]]);
    const { owners, conflicts } = skuOwners([a, b]);
    expect(owners.map((o) => [o.sku, o.product.id])).toEqual([["A", a.id]]);
    expect(conflicts.map((c) => [c.sku, c.other.id])).toEqual([["a", a.id]]);
  });

  it("gives standalone products the product ID and variants their variant ID", () => {
    const single = skuOwners([product(1, [[11, "S"]])]).owners[0];
    const multi = skuOwners([product(2, [[21, "V1"], [22, "V2"]])]).owners[1];
    expect(skuTarget(single, null, "P")).toEqual({ kind: "standalone", value: "P|1" });
    // one Shopify variant, but a Parent ID in Salsify: a variant of that family
    expect(skuTarget(single, "FAM", "P")).toEqual({ kind: "variant", value: "P|11" });
    expect(skuTarget(multi, null, "P")).toEqual({ kind: "variant", value: "P|22" });
  });
});
