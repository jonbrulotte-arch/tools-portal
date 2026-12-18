import ExcelJS from "exceljs";
import type { SalsifyTranslationChange } from "@prisma/client";
import { valueText } from "@/lib/salsify-tasks/translations/plan";

// The Translations Log as an Excel workbook: one row per value written (or failed).

export const REASON_LABEL: Record<string, string> = { MISSING: "Missing", ENGLISH_CHANGED: "English changed", LANGUAGES_SET: "Languages added" };
export const CHANGE_STATUS_LABEL: Record<string, string> = { DONE: "Written", FAILED: "Failed" };

export async function translationsWorkbook(rows: SalsifyTranslationChange[], salsifyUrl: (productId: string) => string | null): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Tools Portal";
  const ws = wb.addWorksheet("Translations");
  ws.columns = [
    { header: "Date (UTC)", key: "date", width: 18 },
    { header: "SKU", key: "sku", width: 20 },
    { header: "Property", key: "property", width: 22 },
    { header: "Language", key: "locale", width: 10 },
    { header: "Why", key: "reason", width: 16 },
    { header: "Result", key: "status", width: 10 },
    { header: "English", key: "source", width: 50 },
    { header: "Translation", key: "after", width: 50 },
    { header: "Before", key: "before", width: 50 },
    { header: "Error", key: "error", width: 40 },
    { header: "Salsify", key: "url", width: 30 },
  ];
  for (const r of rows) {
    const url = salsifyUrl(r.productId);
    ws.addRow({
      date: r.createdAt.toISOString().slice(0, 16).replace("T", " "),
      sku: r.productId,
      property: r.property,
      locale: r.locale,
      reason: REASON_LABEL[r.reason] ?? r.reason,
      status: CHANGE_STATUS_LABEL[r.status] ?? r.status,
      source: valueText(r.source),
      after: valueText(r.after),
      before: valueText(r.before),
      error: r.error ?? "",
      url: url ? { text: "Open", hyperlink: url } : "",
    });
  }
  ws.getColumn("source").alignment = { wrapText: true, vertical: "top" };
  ws.getColumn("after").alignment = { wrapText: true, vertical: "top" };
  ws.getColumn("before").alignment = { wrapText: true, vertical: "top" };
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
