import { adminGraphql, type ShopifyConnection } from "@/lib/shopify/client";
import type { ShopifyProduct } from "@/lib/shopify-listings/product-ids/plan";

// Product ID Sync (Listing Manager) only reads products: every product (any status) with its variants' IDs and SKUs.

const PAGE = 25; // products per page: with 30 variants each this stays well under the query cost limit
const VARIANTS = 30;

type VariantPage = { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { id: string; sku: string | null }[] };
type ProductNode = { id: string; title: string; variants: VariantPage };

const PRODUCTS_QUERY = `query($after: String, $first: Int!) {
  products(first: $first, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { id title variants(first: ${VARIANTS}) { pageInfo { hasNextPage endCursor } nodes { id sku } } }
  }
}`;

/** A product's variants past the first page. */
async function moreVariants(conn: ShopifyConnection, id: string, after: string) {
  const out: VariantPage["nodes"] = [];
  let cursor: string | null = after;
  for (let i = 0; cursor && i < 20; i++) {
    const data: { product: { variants: VariantPage } | null } = await adminGraphql(conn, `query($id: ID!, $after: String) { product(id: $id) { variants(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id sku } } } }`, { id, after: cursor });
    if (!data.product) break;
    out.push(...data.product.variants.nodes);
    cursor = data.product.variants.pageInfo.hasNextPage ? data.product.variants.pageInfo.endCursor : null;
  }
  return out;
}

/** Every product, a page at a time. */
export async function* scanProductIds(conn: ShopifyConnection, opts: { first?: number; maxPages?: number } = {}): AsyncGenerator<ShopifyProduct[]> {
  let after: string | null = null;
  for (let page = 0; page < (opts.maxPages ?? 10_000); page++) {
    const data: { products: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ProductNode[] } } = await adminGraphql(conn, PRODUCTS_QUERY, { after, first: opts.first ?? PAGE });
    const batch: ShopifyProduct[] = [];
    for (const n of data.products.nodes) {
      const more = n.variants.pageInfo.hasNextPage && n.variants.pageInfo.endCursor ? await moreVariants(conn, n.id, n.variants.pageInfo.endCursor) : [];
      batch.push({ id: n.id, title: n.title, variants: [...n.variants.nodes, ...more].map((v) => ({ id: v.id, sku: v.sku ?? "" })) });
    }
    yield batch;
    if (!data.products.pageInfo.hasNextPage) return;
    after = data.products.pageInfo.endCursor;
  }
}
