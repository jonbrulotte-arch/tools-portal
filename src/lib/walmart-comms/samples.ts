import type { WalmartEvent } from "@prisma/client";
import type { NewEvent } from "@/lib/walmart-comms/detect";
import type { WalmartEventType } from "@/lib/walmart-comms/types";

// Example events for Settings → Send sample (made-up order numbers and SKUs).

const d = (label: string, value: string) => ({ label, value });

const SAMPLES: Record<WalmartEventType, Omit<NewEvent, "type" | "dedupeKey" | "occurredAt">> = {
  ORDER_CANCEL_REQUESTED: { title: "PO 1000000001, line 1: customer asked to cancel (SAMPLE-SKU-1)", po: "1000000001", sku: "SAMPLE-SKU-1", details: [d("Customer order", "200000000001"), d("Line", "1"), d("SKU", "SAMPLE-SKU-1"), d("Product", "Example product"), d("Quantity", "1"), d("Status", "Acknowledged"), d("Ship by", "Dec 9, 2026"), d("Action", "Cancel the line in Seller Center with reason Customer requested (CUSTOMER_REQUESTED_SELLER_TO_CANCEL) before it ships.")] },
  ORDER_CANCELLED: { title: "PO 1000000001, line 1 cancelled: SAMPLE-SKU-1", po: "1000000001", sku: "SAMPLE-SKU-1", details: [d("Customer order", "200000000001"), d("Line", "1"), d("SKU", "SAMPLE-SKU-1"), d("Product", "Example product"), d("Quantity cancelled", "1"), d("Reason", "CUSTOMER_REQUESTED_SELLER_TO_CANCEL")] },
  ORDER_NOT_ACKNOWLEDGED: { title: "PO 1000000002 not acknowledged after 14 hours", po: "1000000002", details: [d("Customer order", "200000000002"), d("Ordered", "Dec 8, 2026, 6:12 PM"), d("Ship by", "Dec 10, 2026"), d("Lines", "2 × SAMPLE-SKU-2 (Example product)")] },
  ORDER_SHIP_DUE: { title: "PO 1000000003 must ship today", po: "1000000003", details: [d("Customer order", "200000000003"), d("Ship by", "Dec 9, 2026"), d("Not shipped", "1 × SAMPLE-SKU-3 (Example product)")] },
  ORDER_CREATED: { title: "New order PO 1000000004: SAMPLE-SKU-4", po: "1000000004", details: [d("Customer order", "200000000004"), d("Lines", "1 × SAMPLE-SKU-4 (Example product)")] },
  RETURN_CREATED: { title: "Return 300000000001 started: SAMPLE-SKU-5", returnOrderId: "300000000001", sku: "SAMPLE-SKU-5", details: [d("Customer order", "200000000005"), d("SKU", "SAMPLE-SKU-5"), d("Quantity", "1"), d("Reason", "Defective")] },
  RETURN_DELIVERED: { title: "Return 300000000002 delivered to the return center: SAMPLE-SKU-6", returnOrderId: "300000000002", details: [d("SKU", "SAMPLE-SKU-6"), d("Quantity", "1")] },
  RETURN_COMPLETED: { title: "Return 300000000003 completed: SAMPLE-SKU-7", returnOrderId: "300000000003", details: [d("SKU", "SAMPLE-SKU-7"), d("Quantity", "1")] },
  ITEM_UNPUBLISHED: { title: "SAMPLE-SKU-8 unpublished: Example product", sku: "SAMPLE-SKU-8", details: [d("SKU", "SAMPLE-SKU-8"), d("Product", "Example product"), d("Reasons", "Reasonable price not satisfied")] },
  ITEM_REPUBLISHED: { title: "SAMPLE-SKU-9 is no longer unpublished: Example product", sku: "SAMPLE-SKU-9", details: [d("SKU", "SAMPLE-SKU-9")] },
  ITEM_OUT_OF_STOCK: { title: "SAMPLE-SKU-10 out of stock on Walmart: Example product", sku: "SAMPLE-SKU-10", details: [d("SKU", "SAMPLE-SKU-10")] },
  ITEM_BACK_IN_STOCK: { title: "SAMPLE-SKU-11 back in stock on Walmart: Example product", sku: "SAMPLE-SKU-11", details: [d("SKU", "SAMPLE-SKU-11")] },
  PERFORMANCE_RISK: { title: "On-time delivery: Monitor (88.5%)", details: [d("Metric", "On-time delivery"), d("Rate (last 30 days)", "88.5%"), d("Risk level", "Good → Monitor")] },
  PERFORMANCE_WEEKLY: { title: "Weekly performance scorecard: some metrics to watch", details: [d("On-time delivery", "88.5% · Monitor"), d("Cancellations", "0.4% · Good"), d("Valid tracking", "99.6% · Good")] },
  BUY_BOX_LOST: { title: "SAMPLE-SKU-12: Buy Box win rate 22%", sku: "SAMPLE-SKU-12", details: [d("SKU", "SAMPLE-SKU-12"), d("Buy Box win rate", "22%"), d("Our price", "$24.99"), d("Buy Box price", "$21.49"), d("Walmart's suggested price", "$21.99")] },
};

/** A stored-looking event for the sample email. */
export function sampleEvent(type: WalmartEventType, now = new Date()): WalmartEvent {
  const s = SAMPLES[type];
  return { id: `sample-${type}`, type, dedupeKey: `sample:${type}`, occurredAt: now, title: s.title, po: s.po ?? null, customerOrderId: null, returnOrderId: s.returnOrderId ?? null, sku: s.sku ?? null, data: { details: s.details }, delivery: "immediate", notifiedAt: null, notifyError: null, sentTo: [], createdAt: now };
}
