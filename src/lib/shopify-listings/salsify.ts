import { prisma } from "@/lib/prisma";
import { iterateSalsifyRecords, plainValue, readSalsifyValues } from "@/lib/salsify";
import { getUserSecret } from "@/lib/user-credentials";
import type { ShopifyListingsSettings } from "@/lib/settings";
import { normSku, type SalsifyStatuses } from "@/lib/shopify-listings/classify";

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
