import { walmartRequest, type WalmartCreds } from "@/lib/walmart-comms/client";
import { pickOrders, type Order } from "@/lib/walmart-comms/detect";

// A read-only look at one order as Walmart returns it, to check which fields Walmart fills in (e.g. after a customer
// asks to cancel). Customer details are removed before anything leaves this module, so they're never returned,
// logged or stored.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** Keys that hold the customer's personal details, anywhere in the order. */
const PERSONAL = /email|phone|postal|address|city|zip|firstname|lastname|^name$|^state$|^country$/i;
/** shippingInfo is the customer's name and address apart from these. */
const SHIPPING_KEEP = new Set(["estimatedShipDate", "estimatedDeliveryDate", "methodCode", "carrierMethodCode"]);

/** Pure: the order with customer details removed. */
export function scrubOrder(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map((v) => scrubOrder(v, key));
  if (!isObj(value)) return value;
  const out: Obj = {};
  for (const [k, v] of Object.entries(value)) {
    if (PERSONAL.test(k)) continue;
    if (k === "shippingInfo" && isObj(v)) {
      out[k] = Object.fromEntries(Object.entries(v).filter(([sk]) => SHIPPING_KEEP.has(sk)));
      continue;
    }
    out[k] = scrubOrder(v, k);
  }
  return out;
}

export type OrderLookup = { foundBy: "purchaseOrderId" | "customerOrderId"; orders: unknown[]; summary: Order[] };

/** Pure: the raw order objects from either response shape (GET /v3/orders/{po} or a list). */
export function ordersOf(body: unknown): Obj[] {
  const b = isObj(body) ? body : {};
  if (isObj(b.order)) return [b.order];
  const list = isObj(b.list) ? b.list : {};
  const order = isObj(list.elements) ? list.elements.order : undefined;
  return Array.isArray(order) ? order.filter(isObj) : isObj(order) ? [order] : [];
}

const summarize = (orders: Obj[]) => pickOrders({ list: { elements: { order: orders } } }).rows;

/** Looks the number up as a purchase order, then as a customer order number (Walmart's emails use either). */
export async function lookupOrder(c: WalmartCreds, id: string): Promise<OrderLookup | null> {
  try {
    const orders = ordersOf(await walmartRequest(c, "GET", `/v3/orders/${encodeURIComponent(id)}`));
    if (orders.length) return { foundBy: "purchaseOrderId", orders: orders.map((o) => scrubOrder(o)), summary: summarize(orders) };
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status !== 404 && status !== 400) throw err;
  }
  const orders = ordersOf(await walmartRequest(c, "GET", `/v3/orders?customerOrderId=${encodeURIComponent(id)}&limit=10`));
  if (!orders.length) return null;
  return { foundBy: "customerOrderId", orders: orders.map((o) => scrubOrder(o)), summary: summarize(orders) };
}
