// Product ID Sync: which Salsify record gets which "<prefix>|<id>" value. Pure, so it can be tested on its own.
//
// Shopify products are matched to Salsify by variant SKU (the Salsify product ID):
// - a standalone product (one variant, whose Salsify record has no Parent ID) gets the Shopify product ID;
// - a variant (a product with several variants, or a record with a Parent ID) gets its Shopify variant ID;
// - the variant's parent record (Parent ID + suffix) gets the Shopify product ID.

export type ShopifyVariant = { id: string; sku: string };
export type ShopifyProduct = { id: string; title: string; variants: ShopifyVariant[] };
export type RecordKind = "standalone" | "parent" | "variant";

/** "gid://shopify/Product/8123" → "8123" (a plain number stays as it is). */
export const numericId = (gid: string) => gid.slice(gid.lastIndexOf("/") + 1);

export const storeValue = (prefix: string, id: string) => `${prefix.trim()}|${id}`;

/** Whether a value belongs to the store with this prefix (case-insensitive). */
export const isStoreValue = (v: string, prefix: string) => v.trim().toLowerCase().startsWith(`${prefix.trim().toLowerCase()}|`);

/**
 * The property's values with this store's value set: another store's values are kept, and the store's old value is
 * replaced where it was (any duplicate of it removed).
 */
export function mergeStoreValue(current: string[], prefix: string, value: string): string[] {
  const out: string[] = [];
  let placed = false;
  for (const v of current.map((x) => x.trim()).filter(Boolean)) {
    if (!isStoreValue(v, prefix)) out.push(v);
    else if (!placed) {
      out.push(value);
      placed = true;
    }
  }
  if (!placed) out.push(value);
  return out;
}

export const sameValues = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v.trim() === b[i].trim());

export type SkuOwner = { sku: string; product: ShopifyProduct; variant: ShopifyVariant };
export type SkuConflict = { sku: string; product: ShopifyProduct; variant: ShopifyVariant; other: ShopifyProduct };

/** Each SKU and its variant; a SKU on more than one product is kept on the first and reported for the rest. */
export function skuOwners(products: ShopifyProduct[]): { owners: SkuOwner[]; conflicts: SkuConflict[] } {
  const bySku = new Map<string, SkuOwner>();
  const conflicts: SkuConflict[] = [];
  for (const product of products) {
    for (const variant of product.variants) {
      const sku = variant.sku.trim();
      if (!sku) continue;
      const seen = bySku.get(sku.toLowerCase());
      if (seen) {
        if (seen.product.id !== product.id || seen.variant.id !== variant.id) conflicts.push({ sku, product, variant, other: seen.product });
        continue;
      }
      bySku.set(sku.toLowerCase(), { sku, product, variant });
    }
  }
  return { owners: [...bySku.values()], conflicts };
}

/** A SKU record's kind and the value it gets, given its Parent ID in Salsify (null when it has none). */
export function skuTarget(o: SkuOwner, parentId: string | null, prefix: string): { kind: RecordKind; value: string } {
  const variant = o.product.variants.length > 1 || !!parentId;
  return variant ? { kind: "variant", value: storeValue(prefix, numericId(o.variant.id)) } : { kind: "standalone", value: storeValue(prefix, numericId(o.product.id)) };
}
