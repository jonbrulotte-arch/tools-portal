// Mango orders in the cost report: which order a box belongs to, and the products on it. Mango puts the items (and its
// one tracking number) on a single box of the order, so every box of the order is given the order's items.

/** An order item: our part number (Mango's Item_ID) and how many. */
export type OrderItem = { partNumber: string; qty: number };

const ORDER_IN_TEXT = /\b(?:\d-)?((?:WARR)?ORD\d{4,})\b/i;

/**
 * A box's order: Mango's SO number when the export has it, else the ORD/WARRORD number in its UPS references
 * (e.g. "3-ORD3374102-2:1" or "0-WARRORD0034637-2:1"). Null when there's none.
 */
export function orderRefFrom(so: string | null | undefined, refs: (string | null | undefined)[]): { orderRef: string; warranty: boolean } | null {
  const own = so?.trim().toUpperCase();
  if (own) return { orderRef: own, warranty: own.startsWith("WARR") };
  for (const r of refs) {
    const m = r ? ORDER_IN_TEXT.exec(r) : null;
    if (m) {
      const ref = m[1].toUpperCase();
      return { orderRef: ref, warranty: ref.startsWith("WARR") };
    }
  }
  return null;
}

/** The export's items_array (JSON: [{ "Item_ID": "41561", "Quantity": 2, ... }]) as order items; [] when it can't be read. Prices aren't kept. */
export function parseItemsArray(raw: string | null | undefined): OrderItem[] {
  if (!raw?.trim()) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  return mergeItems((Array.isArray(data) ? data : [data]).map((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    return { partNumber: String(o.Item_ID ?? o.item_id ?? o.ItemID ?? "").trim(), qty: Number(o.Quantity ?? o.quantity ?? o.Qty ?? 1) };
  }));
}

/** Drops blank part numbers, counts a missing or odd quantity as 1, and adds up repeats of the same part. */
export function mergeItems(items: OrderItem[]): OrderItem[] {
  const m = new Map<string, number>();
  for (const i of items) {
    const part = i.partNumber.trim().slice(0, 100);
    if (!part) continue;
    const qty = Number.isFinite(i.qty) && i.qty >= 1 ? Math.round(i.qty) : 1;
    m.set(part, (m.get(part) ?? 0) + qty);
  }
  return [...m.entries()].map(([partNumber, qty]) => ({ partNumber, qty }));
}
