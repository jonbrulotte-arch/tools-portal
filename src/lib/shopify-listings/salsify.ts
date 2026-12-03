import { prisma } from "@/lib/prisma";
import { getSalsifyProperty, iterateSalsifyRecords, plainValue, readSalsifyValues, updateSalsifyProperties } from "@/lib/salsify";
import { getUserSecret } from "@/lib/user-credentials";
import type { ShopifyListingsSettings } from "@/lib/settings";
import { isDraft, normSku, type SalsifyStatuses, type ScannedProduct } from "@/lib/shopify-listings/classify";

// Inventory Status from Salsify for the SKUs of draft products: from the tool's list in one pass when one is
// set (faster), else one product at a time. Errors stop the look-up: no SKU is then treated as Discontinued.

type Actor = { id: string | null; email: string };
type Wait = (ms: number) => Promise<unknown>;
const sleep: Wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The Salsify key a run uses: the person's own when they start it, else the user chosen in Settings. */
export async function resolveListingsKey(s: ShopifyListingsSettings, actor: Actor) {
  if (actor.id) {
    const own = await getUserSecret(actor.id, "salsify");
    if (own) return { key: own, owner: actor.email };
  }
  const keyUserId = s.salsify.keyUserId;
  if (!keyUserId) throw new Error(actor.id ? "Add your Salsify API key in My Profile, or choose whose key scheduled runs use in Settings → Salsify." : "No user is chosen for scheduled runs' Salsify key (Settings → Salsify).");
  const key = await getUserSecret(keyUserId, "salsify");
  if (!key) throw new Error("The user chosen for the Salsify key no longer has a saved key.");
  const owner = (await prisma.user.findUnique({ where: { id: keyUserId }, select: { email: true } }))?.email ?? "chosen user";
  return { key, owner };
}

const values = (v: unknown): string[] => (v == null ? [] : (Array.isArray(v) ? v : [v]).map((x) => plainValue(x) ?? ""));

/** A product's values, retried when Salsify is busy (429 / 5xx). */
async function readWithRetry(key: string, orgId: string, sku: string, property: string, wait: Wait) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readSalsifyValues(key, orgId, sku, property);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt >= 3 || !/\b(429|5\d\d)\b/.test(msg)) throw err;
      await wait([2000, 10_000, 30_000][attempt]);
    }
  }
}

/** Statuses for the given SKUs (normalised). Throws when Salsify can't be read. */
export async function salsifyStatuses(s: ShopifyListingsSettings, key: string, skus: string[], wait: Wait = sleep): Promise<SalsifyStatuses> {
  const { orgId, listId, property } = s.salsify;
  if (!orgId) throw new Error("The Salsify organization ID isn't set (Settings → Salsify).");
  if (!property) throw new Error("The Salsify status property isn't set (Settings → Salsify).");
  const want = new Set(skus.map(normSku).filter(Boolean));
  const out: SalsifyStatuses = new Map();
  if (!want.size) return out;
  if (listId) {
    for await (const page of iterateSalsifyRecords(key, orgId, listId, { wait })) {
      for (const r of page.records) {
        const id = normSku(r.id);
        if (want.has(id)) out.set(id, values(r.record[property]));
      }
    }
  }
  // SKUs not on the list (or no list): one at a time, with the exact SKU spelling Salsify may need
  const original = new Map(skus.filter((x) => x.trim()).map((x) => [normSku(x), x.trim()]));
  for (const id of want) {
    if (out.has(id)) continue;
    out.set(id, await readWithRetry(key, orgId, original.get(id) ?? id, property, wait));
  }
  return out;
}

/** Runs `fn` over `items`, at most `limit` at a time; stops at the first error. */
export async function pool<T>(items: T[], limit: number, fn: (item: T, index: number) => Promise<void>) {
  let next = 0;
  let failed: unknown = null;
  const worker = async () => {
    while (failed == null && next < items.length) {
      const i = next++;
      try {
        await fn(items[i], i);
      } catch (err) {
        failed ??= err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed != null) throw failed;
}

/**
 * Drafts that could be deleted: at least one variant, and every variant has a SKU. (Excluded drafts are still
 * checked, so the log can show the ones the exclusion list saved.)
 */
export const deletableDrafts = (products: ScannedProduct[]) => products.filter((p) => isDraft(p) && p.skus.length > 0 && p.skus.every((x) => x.trim()));

export type DraftStatusOptions = {
  wait?: Wait;
  concurrency?: number;
  /** Called after each product (and before any look-ups); may throw to stop. */
  onProgress?: (done: number, total: number) => Promise<void> | void;
};

/**
 * Statuses for the drafts that could be deleted, with as few Salsify calls as possible: drafts with a variant
 * missing its SKU are skipped, each product's SKUs are checked in turn and the check stops at the
 * first that isn't Discontinued, each SKU is read at most once, and a few products are checked at a time.
 * Throws when Salsify can't be read.
 */
export async function draftStatuses(s: ShopifyListingsSettings, key: string, products: ScannedProduct[], opts: DraftStatusOptions = {}): Promise<SalsifyStatuses> {
  const { orgId, listId, property } = s.salsify;
  if (!orgId) throw new Error("The Salsify organization ID isn't set (Settings → Salsify).");
  if (!property) throw new Error("The Salsify status property isn't set (Settings → Salsify).");
  const wait = opts.wait ?? sleep;
  const drafts = deletableDrafts(products);
  const out: SalsifyStatuses = new Map();
  if (!drafts.length) return out;
  await opts.onProgress?.(0, drafts.length);
  if (listId) {
    const want = new Set(drafts.flatMap((p) => p.skus.map(normSku)));
    for await (const page of iterateSalsifyRecords(key, orgId, listId, { wait })) {
      for (const r of page.records) {
        const id = normSku(r.id);
        if (want.has(id)) out.set(id, values(r.record[property]));
      }
    }
  }
  const want = s.salsify.discontinuedValue.trim().toLowerCase();
  const pending = new Map<string, Promise<string[] | null>>();
  const read = (sku: string) => {
    const id = normSku(sku);
    if (out.has(id)) return Promise.resolve(out.get(id) ?? null);
    let p = pending.get(id);
    if (!p) {
      p = readWithRetry(key, orgId, sku.trim(), property, wait).then((v) => {
        out.set(id, v);
        return v;
      });
      pending.set(id, p);
    }
    return p;
  };
  let done = 0;
  await pool(drafts, opts.concurrency ?? 4, async (p) => {
    for (const sku of p.skus) {
      const v = await read(sku);
      if (!v || !v.some((x) => x.trim().toLowerCase() === want)) break; // this product stays: no need to check its other SKUs
    }
    done++;
    await opts.onProgress?.(done, drafts.length);
  });
  return out;
}

/** What a property is set to so Salsify stops publishing a product: false for a yes/no property, else the text. */
export type HideTarget = { property: string; value: string | boolean; label: string };

/** Works out how to write the "hide" value (once per run): the property must exist in Salsify. */
export async function hideTarget(s: ShopifyListingsSettings, key: string): Promise<HideTarget> {
  const property = s.salsify.hideProperty.trim();
  const text = s.salsify.hideValue.trim();
  if (!property || !text) throw new Error("The Salsify property and value to set before deleting aren't set (Settings → Salsify).");
  const info = await getSalsifyProperty(key, s.salsify.orgId, property);
  if (!info) throw new Error(`Salsify has no property "${property}"`);
  const yesNo = /bool/i.test(info.dataType ?? "");
  return { property, value: yesNo ? false : text, label: `${property} set to ${yesNo ? "No" : text}` };
}

/**
 * Sets the hide property on every SKU of a product before it's deleted, keeping each SKU's previous values.
 * Throws, naming the SKU, at the first that can't be updated (the product must then not be deleted).
 */
export async function hideInSalsify(s: ShopifyListingsSettings, key: string, target: HideTarget, skus: string[], wait: Wait = sleep): Promise<Record<string, string[] | null>> {
  const previous: Record<string, string[] | null> = {};
  for (const raw of skus) {
    const sku = raw.trim();
    if (!sku) continue;
    try {
      previous[sku] = await readWithRetry(key, s.salsify.orgId, sku, target.property, wait);
      if (previous[sku] === null) throw new Error("not in Salsify");
      await updateSalsifyProperties(key, s.salsify.orgId, sku, { [target.property]: target.value }, wait);
    } catch (err) {
      throw new Error(`${sku}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return previous;
}
