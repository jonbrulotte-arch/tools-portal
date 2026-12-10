import type { ItemRow } from "@/lib/walmart-comms/item-sync/plan";

// SKU Clean Up's pure parts.

const norm = (v: string) => v.trim().toLowerCase();

/** Whether a Salsify value (one or several) is the Discontinued value; case and surrounding spaces ignored. */
export function isDiscontinued(values: string[] | null, discontinuedValue: string) {
  const want = norm(discontinuedValue);
  return !!want && !!values?.some((v) => norm(v) === want);
}

/** Listings still in the assortment: Lifecycle Status ACTIVE (published or not). */
export function activeRows(rows: ItemRow[]) {
  return rows.filter((r) => norm(r.lifecycle) === "active");
}

/** A Live run retires nothing when it finds more than its limit (it waits for review instead). */
export const overLimit = (found: number, max: number) => found > max;

/** "Found 312 discontinued SKUs, …" */
export function overLimitMessage(found: number, max: number) {
  return `Found ${found.toLocaleString("en-US")} discontinued SKUs, more than the Live limit of ${max.toLocaleString("en-US")}, so none were retired. Review this run's list and retire them from it, or raise the limit in Settings.`;
}

export const ITEM_STATUSES = ["FOUND", "RETIRING", "RETIRED", "FAILED", "SKIPPED", "PENDING", "MISSING"] as const;
export type CleanupItemStatus = (typeof ITEM_STATUSES)[number];
/** How each result reads on the page and in the CSV. */
export const ITEM_STATUS_LABEL: Record<CleanupItemStatus, string> = { FOUND: "To retire", RETIRING: "Retiring", RETIRED: "Retired", FAILED: "Failed", SKIPPED: "Skipped", PENDING: "Retirement pending", MISSING: "Not in Salsify" };
