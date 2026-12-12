import { prisma } from "@/lib/prisma";
import { toCsv } from "@/lib/csv";
import { ITEM_STATUSES, ITEM_STATUS_LABEL, type CleanupItemStatus } from "@/lib/walmart-comms/sku-cleanup/plan";

/** A run can't list more SKUs than Walmart has active listings; this only guards against a runaway file. */
const MAX_ROWS = 50_000;

export const isItemStatus = (s: string | null | undefined): s is CleanupItemStatus => !!s && (ITEM_STATUSES as readonly string[]).includes(s);

/** Every SKU of a run as CSV (optionally one result only), ordered like the page. Null when the run doesn't exist. */
export async function cleanupCsv(runId: string, status: CleanupItemStatus | null) {
  const run = await prisma.walmartCleanupRun.findUnique({ where: { id: runId }, select: { createdAt: true } });
  if (!run) return null;
  const items = await prisma.walmartCleanupItem.findMany({ where: { runId, ...(status ? { status } : {}) }, orderBy: [{ status: "asc" }, { sku: "asc" }], take: MAX_ROWS });
  const csv = toCsv(
    ["sku", "product_name", "publish_status", "salsify_status", "result", "detail", "retired_at", "retired_by"],
    items.map((i) => [i.sku, i.title, i.publishStatus, i.salsifyStatus, ITEM_STATUS_LABEL[i.status], i.detail, i.retiredAt?.toISOString() ?? "", i.retiredBy]),
  );
  return { csv, rows: items.length, fileName: `sku-clean-up-${run.createdAt.toISOString().slice(0, 10)}${status ? `-${status.toLowerCase()}` : ""}.csv` };
}
