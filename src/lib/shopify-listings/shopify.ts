import { adminGraphql, ShopifyError, testConnection, type ShopifyConnection } from "@/lib/shopify/client";
import type { ScannedProduct } from "@/lib/shopify-listings/classify";

// The Admin API calls the Listing Manager makes. Sales channels are "publications" in the API; only app
// publications (Online Store, Shop, Facebook & Instagram, Google & YouTube, Point of Sale…) count as channels,
// not B2B catalogs.

export const REQUIRED_SCOPES = ["read_products", "write_products", "read_publications", "write_publications"] as const;

const PAGE = 25; // products per page: with 30 variants each this stays well under the query cost limit
const VARIANTS = 30;

export type Channel = { id: string; name: string };

export type PublicationNode = {
  id: string;
  catalog: { title: string; apps?: { nodes: { title: string }[] } } | null;
  channels?: { nodes: { name: string; app: { title: string } | null }[] };
};

const CHANNELS_QUERY = `query($after: String) { publications(first: 50, after: $after, catalogType: APP) { pageInfo { hasNextPage endCursor } nodes {
  id
  catalog { title ... on AppCatalog { apps(first: 1) { nodes { title } } } }
  channels(first: 1) { nodes { name app { title } } }
} } }`;
// Older stores or apps without channel access: the app's name only.
const CHANNELS_QUERY_APPS = `query($after: String) { publications(first: 50, after: $after, catalogType: APP) { pageInfo { hasNextPage endCursor } nodes {
  id
  catalog { title ... on AppCatalog { apps(first: 1) { nodes { title } } } }
} } }`;

/**
 * A channel's name as Shopify admin shows it ("Online Store", "Facebook & Instagram"): the channel's own name, else
 * its app's name, else the catalog title (which for app catalogs is only "Channel Catalog <id>").
 */
export function channelName(n: PublicationNode): string {
  const ch = n.channels?.nodes[0];
  return ch?.name?.trim() || ch?.app?.title?.trim() || n.catalog?.apps?.nodes[0]?.title?.trim() || n.catalog?.title?.trim() || n.id;
}

/** The store's sales channels. */
export async function fetchChannels(conn: ShopifyConnection): Promise<Channel[]> {
  const read = async (query: string) => {
    const out: Channel[] = [];
    let after: string | null = null;
    for (let i = 0; i < 10; i++) {
      const data: { publications: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: PublicationNode[] } } = await adminGraphql(conn, query, { after });
      out.push(...data.publications.nodes.map((n) => ({ id: n.id, name: channelName(n) })));
      if (!data.publications.pageInfo.hasNextPage) break;
      after = data.publications.pageInfo.endCursor;
    }
    return out;
  };
  try {
    return await read(CHANNELS_QUERY);
  } catch (err) {
    if (!(err instanceof ShopifyError)) throw err;
    return read(CHANNELS_QUERY_APPS); // e.g. the channels field isn't available to this app
  }
}

/** The four channels in Shopify's "Include in sales channels" dialog, found by name. */
export const DEFAULT_CHANNEL_NAMES = ["Online Store", "Facebook & Instagram", "Shop", "Google & YouTube"];
export function defaultChannels(all: Channel[]): Channel[] {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").replace(/ and /g, " & ").trim();
  return DEFAULT_CHANNEL_NAMES.map((n) => all.find((c) => norm(c.name) === norm(n))).filter((c): c is Channel => !!c);
}

type ProductNode = {
  id: string;
  title: string;
  status: string;
  variants: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { sku: string | null; price?: string | null }[] };
  resourcePublicationsV2: { nodes: { publication: { id: string } | null }[] };
};

const PRODUCTS_QUERY = `query($after: String, $first: Int!) {
  products(first: $first, after: $after, query: "status:active OR status:draft") {
    pageInfo { hasNextPage endCursor }
    nodes {
      id title status
      variants(first: ${VARIANTS}) { pageInfo { hasNextPage endCursor } nodes { sku price } }
      resourcePublicationsV2(first: 1, catalogType: APP) { nodes { publication { id } } }
    }
  }
}`;

type VariantRow = { sku: string | null; price?: string | null };

/** A product's remaining variants (SKU and price), past the first page. */
async function moreSkus(conn: ShopifyConnection, id: string, after: string): Promise<VariantRow[]> {
  const out: VariantRow[] = [];
  let cursor: string | null = after;
  for (let i = 0; cursor && i < 20; i++) {
    const data: { product: { variants: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: VariantRow[] } } | null } = await adminGraphql(
      conn,
      `query($id: ID!, $after: String) { product(id: $id) { variants(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { sku price } } } }`,
      { id, after: cursor },
    );
    if (!data.product) break;
    out.push(...data.product.variants.nodes);
    cursor = data.product.variants.pageInfo.hasNextPage ? data.product.variants.pageInfo.endCursor : null;
  }
  return out;
}

const toScanned = (n: ProductNode, extra: VariantRow[] = []): ScannedProduct => {
  const variants = [...n.variants.nodes, ...extra];
  return {
    id: n.id,
    title: n.title,
    status: n.status,
    skus: variants.map((v) => v.sku ?? ""),
    onAnyChannel: n.resourcePublicationsV2.nodes.length > 0,
    prices: variants.map((v) => v.price ?? ""),
  };
};

/** Every active and draft product, a page at a time. */
export async function* scanProducts(conn: ShopifyConnection, opts: { first?: number; maxPages?: number } = {}): AsyncGenerator<ScannedProduct[]> {
  let after: string | null = null;
  for (let page = 0; page < (opts.maxPages ?? 10_000); page++) {
    const data: { products: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ProductNode[] } } = await adminGraphql(conn, PRODUCTS_QUERY, { after, first: opts.first ?? PAGE });
    const batch: ScannedProduct[] = [];
    for (const n of data.products.nodes) batch.push(toScanned(n, n.variants.pageInfo.hasNextPage && n.variants.pageInfo.endCursor ? await moreSkus(conn, n.id, n.variants.pageInfo.endCursor) : []));
    yield batch;
    if (!data.products.pageInfo.hasNextPage) return;
    after = data.products.pageInfo.endCursor;
  }
}

/** One product as the rules see it now (null if it no longer exists). */
export async function fetchProduct(conn: ShopifyConnection, id: string): Promise<ScannedProduct | null> {
  const data: { product: ProductNode | null } = await adminGraphql(
    conn,
    `query($id: ID!) { product(id: $id) { id title status variants(first: ${VARIANTS}) { pageInfo { hasNextPage endCursor } nodes { sku price } } resourcePublicationsV2(first: 1, catalogType: APP) { nodes { publication { id } } } } }`,
    { id },
  );
  const n = data.product;
  if (!n) return null;
  return toScanned(n, n.variants.pageInfo.hasNextPage && n.variants.pageInfo.endCursor ? await moreSkus(conn, n.id, n.variants.pageInfo.endCursor) : []);
}

type UserErrors = { field: string[] | null; message: string }[];
const errorsText = (e: UserErrors) => e.map((x) => x.message).join("; ");

/** Adds a product to sales channels. */
export async function publishProduct(conn: ShopifyConnection, id: string, channelIds: string[]): Promise<void> {
  const data: { publishablePublish: { userErrors: UserErrors } } = await adminGraphql(
    conn,
    `mutation($id: ID!, $input: [PublicationInput!]!) { publishablePublish(id: $id, input: $input) { userErrors { field message } } }`,
    { id, input: channelIds.map((publicationId) => ({ publicationId })) },
  );
  if (data.publishablePublish.userErrors.length) throw new Error(errorsText(data.publishablePublish.userErrors));
}

export type ProductSnapshot = {
  id: string;
  title: string;
  handle: string;
  status: string;
  vendor: string;
  productType: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  variants: { id: string; title: string; sku: string | null; barcode: string | null; price: string; compareAtPrice: string | null; options: { name: string; value: string }[] }[];
  images: { url: string; altText: string | null }[];
};

/** What the product looked like, kept in the log before it's deleted (enough to recreate it). */
export async function productSnapshot(conn: ShopifyConnection, id: string): Promise<ProductSnapshot | null> {
  const data: {
    product: {
      id: string;
      title: string;
      handle: string;
      status: string;
      vendor: string;
      productType: string;
      tags: string[];
      createdAt: string;
      updatedAt: string;
      variants: { nodes: { id: string; title: string; sku: string | null; barcode: string | null; price: string; compareAtPrice: string | null; selectedOptions: { name: string; value: string }[] }[] };
      media: { nodes: { image?: { url: string; altText: string | null } | null }[] };
    } | null;
  } = await adminGraphql(
    conn,
    `query($id: ID!) { product(id: $id) {
      id title handle status vendor productType tags createdAt updatedAt
      variants(first: 100) { nodes { id title sku barcode price compareAtPrice selectedOptions { name value } } }
      media(first: 20) { nodes { ... on MediaImage { image { url altText } } } }
    } }`,
    { id },
  );
  const p = data.product;
  if (!p) return null;
  return {
    id: p.id,
    title: p.title,
    handle: p.handle,
    status: p.status,
    vendor: p.vendor,
    productType: p.productType,
    tags: p.tags,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    variants: p.variants.nodes.map((v) => ({ id: v.id, title: v.title, sku: v.sku, barcode: v.barcode, price: v.price, compareAtPrice: v.compareAtPrice, options: v.selectedOptions })),
    images: p.media.nodes.flatMap((m) => (m.image ? [{ url: m.image.url, altText: m.image.altText }] : [])),
  };
}

/** Sets a product's status to Draft (it disappears from every sales channel until it's made Active again). */
export async function draftProduct(conn: ShopifyConnection, id: string): Promise<void> {
  const data: { productUpdate: { product: { id: string; status: string } | null; userErrors: UserErrors } } = await adminGraphql(
    conn,
    `mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id status } userErrors { field message } } }`,
    { product: { id, status: "DRAFT" } },
  );
  if (data.productUpdate.userErrors.length) throw new Error(errorsText(data.productUpdate.userErrors));
  if (data.productUpdate.product?.status !== "DRAFT") throw new Error("Shopify didn't confirm the change to Draft");
}

/** Deletes a product (irreversible). */
export async function deleteProduct(conn: ShopifyConnection, id: string): Promise<void> {
  const data: { productDelete: { deletedProductId: string | null; userErrors: UserErrors } } = await adminGraphql(
    conn,
    `mutation($id: ID!) { productDelete(input: { id: $id }) { deletedProductId userErrors { field message } } }`,
    { id },
  );
  if (data.productDelete.userErrors.length) throw new Error(errorsText(data.productDelete.userErrors));
  if (!data.productDelete.deletedProductId) throw new Error("Shopify didn't confirm the delete");
}

/** Settings → Test: the connection, the scopes this tool needs, the sales channels, and one page of products. */
export async function testListingStore(conn: ShopifyConnection) {
  const c = await testConnection(conn);
  const missingScopes = REQUIRED_SCOPES.filter((s) => !c.scopes.includes(s) && !(s.startsWith("read_") && c.scopes.includes(s.replace("read_", "write_"))));
  let channels: Channel[] = [];
  let sample: ScannedProduct | null = null;
  let error: string | null = null;
  try {
    channels = await fetchChannels(conn);
    for await (const page of scanProducts(conn, { first: 1, maxPages: 1 })) sample = page[0] ?? null;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  return { shopName: c.shopName, scopes: c.scopes, missingScopes, channels, sample, error };
}
