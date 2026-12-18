import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import type { ListingChange, ListingStore } from "@prisma/client";

// The Log as an Excel workbook: one row per change, with the deleted products' saved copies on their own sheet.

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const STATUS_LABEL: Record<string, string> = { DONE: "Done", PREVIEW: "Preview (not changed)", FAILED: "Failed", HELD_CAP: "Held (over the deletion cap)", SKIPPED_EXCLUDED: "Skipped (excluded)", ZERO_PRICE: "Error: $0.00 price (moved to Draft)" };
export const ACTION_LABEL: Record<string, string> = { PUBLISH: "Add to sales channels", DELETE: "Delete", DRAFT: "Move to Draft" };

type Snapshot = { handle?: string; vendor?: string; tags?: string[]; variants?: { sku: string | null; price: string; barcode: string | null; title: string }[]; images?: { url: string }[]; salsify?: { property: string; previous: Record<string, string[] | null>; parents?: { id: string; status: string; previous?: string[]; note?: string }[] } };

export async function changesWorkbook(rows: (ListingChange & { store: Pick<ListingStore, "name" | "shopDomain"> })[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Tools Portal";
  const head = (ws: ExcelJS.Worksheet) => {
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } };
    ws.views = [{ state: "frozen", ySplit: 1 }];
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } };
  };
  const ws = wb.addWorksheet("Changes");
  ws.columns = [
    { header: "Date (UTC)", key: "date", width: 18 },
    { header: "Store", key: "store", width: 22 },
    { header: "Action", key: "action", width: 22 },
    { header: "Status", key: "status", width: 26 },
    { header: "Product", key: "title", width: 40 },
    { header: "SKUs", key: "skus", width: 30 },
    { header: "Detail", key: "detail", width: 48 },
    { header: "Error", key: "error", width: 40 },
    { header: "By", key: "by", width: 24 },
    { header: "Shopify product ID", key: "id", width: 34 },
  ];
  for (const r of rows) {
    ws.addRow({ date: r.createdAt.toISOString().slice(0, 16).replace("T", " "), store: r.store.name, action: ACTION_LABEL[r.action], status: STATUS_LABEL[r.status], title: r.title, skus: r.skus.join(", "), detail: r.detail ?? "", error: r.error ?? "", by: r.actorEmail ?? "", id: r.productId });
  }
  head(ws);
  const del = rows.filter((r) => r.snapshot);
  if (del.length) {
    const sn = wb.addWorksheet("Deleted products");
    sn.columns = [
      { header: "Deleted (UTC)", key: "date", width: 18 },
      { header: "Store", key: "store", width: 22 },
      { header: "Product", key: "title", width: 40 },
      { header: "Handle", key: "handle", width: 30 },
      { header: "Vendor", key: "vendor", width: 18 },
      { header: "Tags", key: "tags", width: 24 },
      { header: "Variant", key: "variant", width: 20 },
      { header: "SKU", key: "sku", width: 18 },
      { header: "Price", key: "price", width: 10 },
      { header: "Barcode", key: "barcode", width: 16 },
      { header: "Salsify before", key: "salsify", width: 28 },
      { header: "Parent record", key: "parent", width: 40 },
      { header: "Images", key: "images", width: 60 },
    ];
    for (const r of del) {
      const s = r.snapshot as Snapshot;
      for (const v of s.variants?.length ? s.variants : [null]) {
        sn.addRow({ date: r.createdAt.toISOString().slice(0, 16).replace("T", " "), store: r.store.name, title: r.title, handle: s.handle ?? "", vendor: s.vendor ?? "", tags: (s.tags ?? []).join(", "), variant: v?.title ?? "", sku: v?.sku ?? "", price: v?.price ?? "", barcode: v?.barcode ?? "", salsify: salsifyBefore(s, v?.sku ?? null), parent: parentText(s), images: (s.images ?? []).map((i) => i.url).join(" ") });
      }
    }
    head(sn);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Salsify values as people read them: a yes/no property's true/false as Yes/No. */
const shown = (v: string[] | undefined) => v?.filter(Boolean).map((x) => (x === "true" ? "Yes" : x === "false" ? "No" : x)).join(", ") || "(blank)";

/** A SKU's value in Salsify before the delete changed it ("" when Salsify wasn't updated). */
function salsifyBefore(s: Snapshot, sku: string | null) {
  const v = s.salsify && sku ? s.salsify.previous[sku.trim()] : undefined;
  return v === undefined ? "" : v === null ? "not in Salsify" : `${s.salsify!.property}: ${shown(v)}`;
}

/** The variant family's parent record: its value before the change, or why it was left alone. */
function parentText(s: Snapshot) {
  return (s.salsify?.parents ?? []).map((x) => (x.status === "hidden" ? `${x.id}: ${shown(x.previous)} before` : (x.note ?? x.id))).join("; ");
}

export function xlsxResponse(buf: Buffer, fileName: string) {
  return new NextResponse(new Uint8Array(buf), { headers: { "Content-Type": XLSX_TYPE, "Content-Disposition": `attachment; filename="${fileName.replace(/"/g, "")}"`, "Cache-Control": "no-store" } });
}
