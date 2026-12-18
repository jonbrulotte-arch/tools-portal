import type { SalsifyFieldMap } from "@/lib/settings";

// Salsify REST API (v1): https://app.salsify.com/api/v1/orgs/{org_id}/products/{product_id}
// Authenticated with the signed-in user's own API key (Bearer token), stored in their profile.

// SALSIFY_API_BASE lets tests and local development point at a stand-in server.
const BASE = process.env.SALSIFY_API_BASE?.replace(/\/$/, "") || "https://app.salsify.com/api/v1";
/** Single-product reads and key checks. */
const TIMEOUT_MS = 30_000;
/** List pages: Salsify works out list membership and returns full records, which can take a while. */
const LIST_TIMEOUT_MS = 120_000;
const LIST_PAGE_SIZE = 25;

/** A product's page in Salsify's web app (the product ID is the SKU); null without an organization ID or SKU. */
export function salsifyProductUrl(orgId: string | null | undefined, productId: string): string | null {
  const org = orgId?.trim();
  const id = productId.trim();
  if (!org || !id) return null;
  return `https://app.salsify.com/app/orgs/${encodeURIComponent(org)}/products/${encodeURIComponent(id)}`;
}
/** Waits before each retry of a list page (unless Salsify sends Retry-After). */
const LIST_RETRY_MS = [5_000, 15_000, 30_000, 60_000];

/** A Salsify failure worth trying again (timeout, connection error, 429/5xx). */
class SalsifyRetryable extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

export type SalsifyProduct = {
  partNumber: string;
  name: string | null;
  weight: number | null; // lb
  length: number | null; // in
  width: number | null;
  height: number | null;
  packaging: string | null;
  /** Where the weight and size came from: the main (shipping) fields, the fallback (UPC) fields, or a mix. */
  source: "primary" | "fallback" | "mixed" | null;
  /** Fields whose value came from the fallback set. */
  fromFallback: ("weight" | "length" | "width" | "height")[];
};

async function salsifyFetch(apiKey: string, path: string, timeoutMs = TIMEOUT_MS, write?: { method: "PUT"; body: unknown }) {
  try {
    return await fetch(`${BASE}${path}`, {
      method: write?.method ?? "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json", ...(write ? { "Content-Type": "application/json" } : {}) },
      body: write ? JSON.stringify(write.body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    if (e.name === "TimeoutError") throw new SalsifyRetryable(`Salsify didn't answer within ${timeoutMs / 1000}s`);
    throw new SalsifyRetryable(`Couldn't connect to Salsify (${e.cause?.code ?? e.message})`);
  }
}

async function failure(res: Response, what: string): Promise<Error> {
  if (res.status === 401) return new Error("Salsify rejected your API key. Check it in My Profile → Salsify API key.");
  if (res.status === 403) return new Error("Your Salsify API key doesn't have access to this organization. Check the organization ID in the tool's Settings.");
  const body = (await res.json().catch(() => ({}))) as { errors?: string[]; error?: string };
  return new Error(`${what} failed (${res.status})${body.errors?.length ? `: ${body.errors.join("; ")}` : body.error ? `: ${body.error}` : ""}`);
}

/** A Salsify value can be a string, number, list or per-locale object; take the first plain value. */
export function plainValue(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return plainValue(v[0]);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return plainValue(o["en-US"] ?? Object.values(o)[0]);
  }
  return null;
}

function num(v: unknown): number | null {
  const s = plainValue(v);
  if (s == null) return null;
  const n = Number(s.replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

const SIZE = ["weight", "length", "width", "height"] as const;

/**
 * Reads weight and size from the main fields. If any is missing, the whole fallback set is used when it's
 * complete (so weight and box always describe the same package); otherwise each gap is filled from the
 * fallback where it has a value.
 */
export function mapProduct(record: Record<string, unknown>, fields: SalsifyFieldMap, partNumber: string): SalsifyProduct {
  const read = (names: Record<(typeof SIZE)[number], string>) => Object.fromEntries(SIZE.map((k) => [k, names[k] ? num(record[names[k]]) : null])) as Record<(typeof SIZE)[number], number | null>;
  const primary = read(fields);
  const fallback = fields.fallback ? read(fields.fallback) : { weight: null, length: null, width: null, height: null };
  const complete = (v: Record<string, number | null>) => SIZE.every((k) => v[k] != null);
  let size = primary;
  let fromFallback: SalsifyProduct["fromFallback"] = [];
  if (!complete(primary)) {
    if (complete(fallback)) {
      size = fallback;
      fromFallback = [...SIZE];
    } else {
      size = Object.fromEntries(SIZE.map((k) => [k, primary[k] ?? fallback[k]])) as typeof primary;
      fromFallback = SIZE.filter((k) => primary[k] == null && fallback[k] != null);
    }
  }
  const any = SIZE.some((k) => size[k] != null);
  return {
    partNumber: plainValue(record["salsify:id"]) ?? partNumber,
    name: plainValue(record[fields.name]),
    ...size,
    packaging: fromFallback.length === SIZE.length ? null : plainValue(record[fields.packaging]),
    source: !any ? null : fromFallback.length === 0 ? "primary" : fromFallback.length === SIZE.length ? "fallback" : "mixed",
    fromFallback,
  };
}

/** Looks a product up by its Salsify product ID (our part number). */
export async function fetchSalsifyProduct(apiKey: string, orgId: string, partNumber: string, fields: SalsifyFieldMap): Promise<SalsifyProduct | null> {
  if (!orgId) throw new Error("The Salsify organization ID isn't set (tool Settings → Salsify).");
  const res = await salsifyFetch(apiKey, `/orgs/${encodeURIComponent(orgId)}/products/${encodeURIComponent(partNumber)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res, "Salsify product lookup");
  return mapProduct((await res.json()) as Record<string, unknown>, fields, partNumber);
}

/** Checks a key against the organization by reading one product. */
export async function testSalsifyKey(apiKey: string, orgId: string): Promise<{ products: number | null }> {
  if (!orgId) throw new Error("The Salsify organization ID isn't set yet; ask whoever manages the Shipping Rates Generator settings.");
  const res = await salsifyFetch(apiKey, `/orgs/${encodeURIComponent(orgId)}/products?per_page=1`);
  if (!res.ok) throw await failure(res, "Salsify test");
  const body = (await res.json().catch(() => ({}))) as { meta?: { total_entries?: number } };
  return { products: body.meta?.total_entries ?? null };
}

/** A list ID from a bare ID or a pasted Salsify list address (…/product_lists/<id> or …/lists/<id>). */
export function normalizeListId(input: string): string {
  const v = input.trim();
  const m = v.match(/\/(?:product_lists|lists)\/([^/?#\s]+)/);
  return (m ? decodeURIComponent(m[1]) : v).trim();
}

/** Salsify's list filter. The ID must be quoted: newer IDs look like s-1234abcd-… */
export const listFilter = (listId: string) => `=list:'${listId.replace(/'/g, "\\'")}'`;

type ListPage = { records: Record<string, unknown>[]; cursor: string | null; total: number | null };
type Wait = (ms: number) => Promise<unknown>;
const sleep: Wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** One page of the products matching a filter (a list's filter, or any other), cursor paging. */
async function listPageOnce(apiKey: string, orgId: string, listId: string, cursor: string | null, perPage: number, filter = listFilter(listId)): Promise<ListPage> {
  const q = new URLSearchParams({ filter, per_page: String(perPage) });
  if (cursor) q.set("cursor", cursor);
  const res = await salsifyFetch(apiKey, `/orgs/${encodeURIComponent(orgId)}/products?${q}`, LIST_TIMEOUT_MS);
  if (res.status === 429 || res.status >= 500) {
    const ra = Number(res.headers.get("retry-after"));
    throw new SalsifyRetryable(`Salsify list read failed (${res.status})`, Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 120_000) : null);
  }
  if ((res.status === 404 || res.status === 422) && !listId) {
    const body = (await res.json().catch(() => ({}))) as { errors?: string[] };
    throw new Error(`Salsify couldn't search for ${filter}${body.errors?.length ? ` (${body.errors.join("; ")})` : ""}`);
  }
  if (res.status === 404 || res.status === 422) {
    const body = (await res.json().catch(() => ({}))) as { errors?: string[] };
    throw new Error(`Salsify couldn't read list ${listId}${body.errors?.length ? ` (${body.errors.join("; ")})` : ""}. Check the list ID in Settings → Products, and that it's a product list your key can see.`);
  }
  if (!res.ok) throw await failure(res, "Salsify list read");
  const body = (await res.json()) as { data?: Record<string, unknown>[]; meta?: { cursor?: string | null; total_entries?: number | string } };
  return { records: body.data ?? [], cursor: body.meta?.cursor ?? null, total: body.meta?.total_entries != null ? Number(body.meta.total_entries) : null };
}

/** A list page, retried on timeouts, connection errors and 429/5xx (waits 5 s, 15 s, 30 s, 60 s). */
async function listPage(apiKey: string, orgId: string, listId: string, cursor: string | null, perPage: number, wait: Wait = sleep, filter?: string): Promise<ListPage> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await listPageOnce(apiKey, orgId, listId, cursor, perPage, filter);
    } catch (err) {
      if (!(err instanceof SalsifyRetryable)) throw err;
      if (attempt >= LIST_RETRY_MS.length) throw new Error(`${err.message} (gave up after ${attempt + 1} tries)`);
      await wait(err.retryAfterMs ?? LIST_RETRY_MS[attempt]);
    }
  }
}

/** Salsify filter for products whose property equals a value, e.g. ='Parent ID':'IMPC3AM-70'. */
export const propertyFilter = (property: string, value: string) => `='${property.replace(/'/g, "\\'")}':'${value.replace(/'/g, "\\'")}'`;

/** Every product matching a Salsify filter (raw records; meant for small result sets, at most `max`). */
export async function searchSalsifyRecords(apiKey: string, orgId: string, filter: string, opts: { wait?: Wait; max?: number } = {}): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 50; page++) {
    const r = await listPage(apiKey, orgId, "", cursor, 100, opts.wait, filter);
    out.push(...r.records);
    if (out.length > (opts.max ?? 2000)) throw new Error(`Salsify returned more than ${opts.max ?? 2000} products for ${filter}`);
    if (!r.cursor || !r.records.length) break;
    cursor = r.cursor;
  }
  return out;
}

/**
 * Every product record on a Salsify list, a page at a time (raw, each once, with its part number).
 * Salsify's cursor is a stateless "search after" marker, so pages can be read while quoting for hours.
 */
export async function* iterateSalsifyRecords(apiKey: string, orgId: string, listId: string, opts: { maxProducts?: number; wait?: Wait; pageSize?: number } = {}) {
  if (!orgId) throw new Error("The Salsify organization ID isn't set (tool Settings → Salsify).");
  if (!listId) throw new Error("No Salsify list is set (tool Settings).");
  const maxProducts = opts.maxProducts ?? 20_000;
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 5000; page++) {
    const started = Date.now();
    const r = await listPage(apiKey, orgId, listId, cursor, opts.pageSize ?? LIST_PAGE_SIZE, opts.wait);
    const records: { id: string; record: Record<string, unknown> }[] = [];
    for (const rec of r.records) {
      const id = plainValue(rec["salsify:id"]);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      records.push({ id, record: rec });
    }
    if (seen.size > maxProducts) throw new Error(`The list has more than ${maxProducts.toLocaleString("en-US")} products; use a smaller list.`);
    yield { records, total: r.total, ms: Date.now() - started };
    if (!r.cursor || !r.records.length) return;
    cursor = r.cursor;
  }
}

/** Every product on a Salsify list, a page at a time, mapped to weight and size (with the UPC fallback). */
/** Every product matching a Salsify filter, a page at a time (deduplicated by product ID). */
export async function* iterateSalsifyFilter(apiKey: string, orgId: string, filter: string, opts: { maxProducts?: number; wait?: Wait; pageSize?: number } = {}) {
  if (!orgId) throw new Error("The Salsify organization ID isn't set (tool Settings → Salsify).");
  const maxProducts = opts.maxProducts ?? 50_000;
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 5000; page++) {
    const r = await listPage(apiKey, orgId, "", cursor, opts.pageSize ?? LIST_PAGE_SIZE, opts.wait, filter);
    const records: { id: string; record: Record<string, unknown> }[] = [];
    for (const rec of r.records) {
      const id = plainValue(rec["salsify:id"]);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      records.push({ id, record: rec });
    }
    if (seen.size > maxProducts) throw new Error(`More than ${maxProducts.toLocaleString("en-US")} products match ${filter}.`);
    yield { records, total: r.total };
    if (!r.cursor || !r.records.length) return;
    cursor = r.cursor;
  }
}

export async function* iterateSalsifyList(apiKey: string, orgId: string, listId: string, fields: SalsifyFieldMap, opts: { maxProducts?: number; wait?: Wait; pageSize?: number } = {}) {
  for await (const page of iterateSalsifyRecords(apiKey, orgId, listId, opts)) {
    yield { products: page.records.map((r) => mapProduct(r.record, fields, r.id)), total: page.total, ms: page.ms };
  }
}

/** Every product on a list at once (small lists and tests). */
export async function fetchSalsifyList(apiKey: string, orgId: string, listId: string, fields: SalsifyFieldMap, opts: { maxProducts?: number; wait?: Wait; pageSize?: number } = {}): Promise<SalsifyProduct[]> {
  const out: SalsifyProduct[] = [];
  for await (const page of iterateSalsifyList(apiKey, orgId, listId, fields, opts)) out.push(...page.products);
  return out;
}

/** The first few raw records of a list and its size (one try: it answers a button click). */
export async function sampleSalsifyList(apiKey: string, orgId: string, listId: string, count = 5) {
  if (!orgId) throw new Error("The Salsify organization ID isn't set (tool Settings → Salsify).");
  if (!listId) throw new Error("Enter the Salsify list ID first.");
  const r = await listPageOnce(apiKey, orgId, listId, null, count);
  return { total: r.total, records: r.records.map((rec) => ({ id: plainValue(rec["salsify:id"]) ?? "?", record: rec })) };
}

/** First page of a list, for the Settings test. */
export async function testSalsifyList(apiKey: string, orgId: string, listId: string, fields: SalsifyFieldMap) {
  const r = await sampleSalsifyList(apiKey, orgId, listId, 5);
  return { total: r.total, sample: r.records.map((x) => mapProduct(x.record, fields, x.id)) };
}

// ─── Writes (blended cost push) ──────────────────────────────────────────────

export type SalsifyPropertyInfo = { id: string; name: string | null; dataType: string | null; multiValued: boolean | null };

/** A property's definition (does it exist, its type, whether it holds several values). Null if it doesn't exist. */
export async function getSalsifyProperty(apiKey: string, orgId: string, propertyId: string): Promise<SalsifyPropertyInfo | null> {
  if (!orgId) throw new Error("The Salsify organization ID isn't set (tool Settings → Salsify).");
  const res = await salsifyFetch(apiKey, `/orgs/${encodeURIComponent(orgId)}/properties/${encodeURIComponent(propertyId)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res, "Salsify property lookup");
  const p = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const multiKey = Object.keys(p).find((k) => /multi|many/i.test(k));
  return {
    id: String(p["salsify:id"] ?? propertyId),
    name: typeof p["salsify:name"] === "string" ? (p["salsify:name"] as string) : null,
    dataType: typeof p["salsify:data_type"] === "string" ? (p["salsify:data_type"] as string) : null,
    multiValued: multiKey ? Boolean(p[multiKey]) : null,
  };
}

const WRITE_RETRY_MS = [2_000, 5_000, 15_000, 30_000];

/**
 * Sets one property on a product (PUT replaces just that property's values). Retries throttling and
 * temporary errors; 404 = no such product, 401/403 = the key can't edit. `wait` is for tests.
 */
export async function updateSalsifyProduct(apiKey: string, orgId: string, partNumber: string, property: string, values: string[], wait: Wait = sleep) {
  return updateSalsifyProperties(apiKey, orgId, partNumber, { [property]: values }, wait);
}

/** Sets several properties on a product in one PUT (each property's values are replaced). Same retries as above. */
/** A value written to a property: text, a list, yes/no, or a localized value by locale ({ "fr-CA": "Rouge" }). */
export type SalsifyWriteValue = string | string[] | boolean | Record<string, string | string[]>;

export async function updateSalsifyProperties(apiKey: string, orgId: string, partNumber: string, properties: Record<string, SalsifyWriteValue>, wait: Wait = sleep) {
  const path = `/orgs/${encodeURIComponent(orgId)}/products/${encodeURIComponent(partNumber)}`;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await salsifyFetch(apiKey, path, TIMEOUT_MS, { method: "PUT", body: properties });
    } catch (err) {
      if (attempt < WRITE_RETRY_MS.length) {
        await wait(WRITE_RETRY_MS[attempt]);
        continue;
      }
      throw err;
    }
    if (res.ok) return;
    if (res.status === 404) throw new Error(`Product ${partNumber} isn't in Salsify`);
    if (res.status === 401 || res.status === 403) throw new Error(`The Salsify key can't edit product ${partNumber} (HTTP ${res.status}); it needs edit rights in Salsify`);
    if ((res.status === 429 || res.status >= 500) && attempt < WRITE_RETRY_MS.length) {
      const after = Number(res.headers.get("retry-after"));
      await wait(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 120_000) : WRITE_RETRY_MS[attempt]);
      continue;
    }
    throw await failure(res, `Salsify update of ${partNumber}`);
  }
}

/** A product's raw record, or null if it doesn't exist. */
export async function readSalsifyRecord(apiKey: string, orgId: string, partNumber: string): Promise<Record<string, unknown> | null> {
  const res = await salsifyFetch(apiKey, `/orgs/${encodeURIComponent(orgId)}/products/${encodeURIComponent(partNumber)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res, "Salsify product lookup");
  return (await res.json()) as Record<string, unknown>;
}

/** A product's current values for one property (to confirm a write), or null if the product doesn't exist. */
export async function readSalsifyValues(apiKey: string, orgId: string, partNumber: string, property: string): Promise<string[] | null> {
  const res = await salsifyFetch(apiKey, `/orgs/${encodeURIComponent(orgId)}/products/${encodeURIComponent(partNumber)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw await failure(res, "Salsify product lookup");
  const v = ((await res.json()) as Record<string, unknown>)[property];
  if (v == null) return [];
  return (Array.isArray(v) ? v : [v]).map((x) => plainValue(x) ?? "");
}
