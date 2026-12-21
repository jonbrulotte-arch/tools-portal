// Pure rules: which products the Listing Manager acts on. No network or database, so every rule is unit tested.
//   Excluded:  any variant SKU on the exclusion list → never touched.
//   $0.00:     ACTIVE with any variant priced $0.00 → move to Draft (before Group 1, so it isn't added to channels).
//   Group 1:   ACTIVE and on no sales channel → add to the store's chosen channels.
//   Group 2:   DRAFT, with at least one SKU, and every SKU Discontinued in Salsify → delete.
// A SKU missing from Salsify, or with no value, is not Discontinued, so its product is never deleted.

export type ScannedProduct = {
  id: string;
  title: string;
  status: string;
  /** Every variant's SKU (blank ones included, as ""). */
  skus: string[];
  /** Whether it's on at least one sales channel. */
  onAnyChannel: boolean;
  /** Each variant's price, in the same order as `skus` (Shopify's decimal string, e.g. "0.00"). */
  prices?: string[];
};

export type Classification =
  | { group: "draft"; excluded: boolean; zeroSkus: string[] }
  | { group: "publish"; excluded: boolean }
  | { group: "delete"; excluded: boolean }
  | { group: null; excluded: boolean; reason?: string };

/** SKUs compared trimmed and case-insensitively. */
export const normSku = (s: string) => s.trim().toUpperCase();

/** Whether a product is a draft whose SKUs need a Salsify look-up. */
export const isDraft = (p: Pick<ScannedProduct, "status">) => p.status === "DRAFT";

/**
 * Salsify statuses: SKU (normalised) → the property's values, null when the product isn't in Salsify, or undefined
 * when it wasn't looked up (e.g. Salsify isn't set up).
 */
export type SalsifyStatuses = Map<string, string[] | null>;

/** Every SKU is Discontinued (each has a value equal to `discontinued`, ignoring case and spaces). */
export function allDiscontinued(skus: string[], statuses: SalsifyStatuses, discontinued: string): { ok: boolean; reason?: string } {
  const want = discontinued.trim().toLowerCase();
  const list = skus.map(normSku);
  if (!list.length) return { ok: false, reason: "No variants" };
  if (list.some((s) => !s)) return { ok: false, reason: "A variant has no SKU" };
  for (const sku of list) {
    if (!statuses.has(sku)) return { ok: false, reason: `${sku}: not checked in Salsify` };
    const v = statuses.get(sku);
    if (v == null) return { ok: false, reason: `${sku}: not in Salsify` };
    if (!v.some((x) => x.trim().toLowerCase() === want)) return { ok: false, reason: `${sku}: ${v.filter(Boolean).join(", ") || "no status"}` };
  }
  return { ok: true };
}

/** A price of zero ("0.00", "0", "0.0"); a blank or unreadable price isn't treated as zero. */
export const isZeroPrice = (price: string | null | undefined) => price != null && price.trim() !== "" && Number(price) === 0;

/** The SKUs (or "(no SKU)") of the variants priced $0.00. */
export function zeroPriceSkus(p: Pick<ScannedProduct, "skus" | "prices">): string[] {
  return (p.prices ?? []).flatMap((price, i) => (isZeroPrice(price) ? [p.skus[i]?.trim() || "(no SKU)"] : []));
}

export function classify(p: ScannedProduct, exclusions: Set<string>, statuses: SalsifyStatuses, discontinued: string): Classification {
  const excluded = p.skus.some((s) => s.trim() && exclusions.has(normSku(s)));
  if (p.status === "ACTIVE") {
    const zeroSkus = zeroPriceSkus(p);
    if (zeroSkus.length) return { group: "draft", excluded, zeroSkus };
  }
  if (p.status === "ACTIVE" && !p.onAnyChannel) return { group: "publish", excluded };
  if (isDraft(p)) {
    const d = allDiscontinued(p.skus, statuses, discontinued);
    return d.ok ? { group: "delete", excluded } : { group: null, excluded, reason: d.reason };
  }
  return { group: null, excluded };
}
