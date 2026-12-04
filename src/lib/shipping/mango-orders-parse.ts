// Reads Mango's order search page ("search?search=<SO or PO>"): for each order line found, its SO number, tracking
// number and items. Pure (no network), so it can be tested against a saved page. The page also carries the order's
// XML (with the customer's address) and a customer name column: both are cut out before anything is read.
import { MangoLayoutError, tables } from "@/lib/shipping/mango-inventory-parse";
import { mergeItems, type OrderItem } from "@/lib/shipping/order-items";

export type MangoOrderLine = { so: string | null; tracking: string | null; items: OrderItem[] };

/** Removes the order XML and any customer-name cells, so personal details never reach the parser's output. */
export function stripPersonal(html: string): string {
  return html
    .replace(/<\?xml[\s\S]*?<\/ORDER>/gi, "")
    .replace(/<ORDER>[\s\S]*?<\/ORDER>/gi, "");
}

export function parseOrderSearch(html: string): MangoOrderLine[] {
  if (!/Search Result for/i.test(html)) throw new MangoLayoutError("Mango order search page not recognised: no \"Search Result for\" heading (the page layout changed, or Mango asked to log in)");
  for (const t of tables(stripPersonal(html))) {
    const at = t.findIndex((r) => {
      const names = r.map((c) => c.text);
      return names.includes("SO Number") && names.includes("Tracking Number") && (names.includes("Items Array") || names.includes("Item ID"));
    });
    if (at < 0) continue;
    const names = t[at].map((c) => c.text);
    const col = (n: string) => names.indexOf(n);
    const cell = (r: { text: string }[], n: string) => (col(n) >= 0 ? (r[col(n)]?.text ?? "").trim() : "");
    const out: MangoOrderLine[] = [];
    for (const r of t.slice(at + 1)) {
      if (r.length < names.length - 1) continue;
      // "ID: 94772 Qty:2" per item; the Item ID / Qty columns when the array is blank
      let items = mergeItems([...cell(r, "Items Array").matchAll(/ID:\s*(\S+)\s*Qty:\s*(\d+)/gi)].map(([, id, q]) => ({ partNumber: id, qty: Number(q) })));
      if (!items.length && cell(r, "Item ID")) items = mergeItems([{ partNumber: cell(r, "Item ID"), qty: Number(cell(r, "Qty")) || 1 }]);
      out.push({ so: cell(r, "SO Number").toUpperCase() || null, tracking: cell(r, "Tracking Number").replace(/\s/g, "").toUpperCase() || null, items });
    }
    return out;
  }
  throw new MangoLayoutError("Mango order search page not recognised: no results table with SO Number, Tracking Number and Items Array");
}
