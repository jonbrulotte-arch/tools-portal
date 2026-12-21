// Walmart MP Comms Manager: every notification type the tool can send, where it comes from and its default
// delivery. No imports, so settings, the runner and the browser can all use it.

/** What the tool polls on Walmart's API. */
export type WalmartSource = "orders" | "returns" | "items" | "performance" | "buybox";
/** How a type's events are emailed: not at all, at the check that finds them, or in the daily summary. */
export type Delivery = "off" | "immediate" | "digest";

export type WalmartEventTypeInfo = {
  key: string;
  source: WalmartSource;
  group: "Orders" | "Returns" | "Items" | "Performance" | "Pricing";
  label: string;
  /** When it fires, for Settings and the help. */
  description: string;
  defaultDelivery: Delivery;
  /** The deliveries offered (the weekly scorecard is either on or off). */
  deliveries: readonly Delivery[];
};

const ALL: readonly Delivery[] = ["off", "immediate", "digest"];

export const WALMART_EVENT_TYPES = [
  { key: "ORDER_CANCEL_REQUESTED", source: "orders", group: "Orders", label: "Cancellation requested", description: "A customer asked to cancel an order line that hasn't shipped (Walmart flags it; the line stays open). Cancel it in Seller Center before it ships.", defaultDelivery: "immediate", deliveries: ALL },
  { key: "ORDER_CANCELLED", source: "orders", group: "Orders", label: "Order line cancelled", description: "An order line was cancelled (by Walmart, the customer or us), with Walmart's cancellation reason.", defaultDelivery: "immediate", deliveries: ALL },
  { key: "ORDER_NOT_ACKNOWLEDGED", source: "orders", group: "Orders", label: "Order not acknowledged", description: "An order is still not acknowledged after the set number of hours, so Walmart may auto-cancel it.", defaultDelivery: "immediate", deliveries: ALL },
  { key: "ORDER_SHIP_DUE", source: "orders", group: "Orders", label: "Order due to ship", description: "An acknowledged order must ship today, or is past its ship date, and hasn't shipped. Once a day per order.", defaultDelivery: "immediate", deliveries: ALL },
  { key: "ORDER_CREATED", source: "orders", group: "Orders", label: "New order", description: "A new order came in.", defaultDelivery: "off", deliveries: ALL },
  { key: "RETURN_CREATED", source: "returns", group: "Returns", label: "Return started", description: "A customer started a return, with the reason they gave.", defaultDelivery: "digest", deliveries: ALL },
  { key: "RETURN_DELIVERED", source: "returns", group: "Returns", label: "Return delivered", description: "A return arrived back at the return center.", defaultDelivery: "off", deliveries: ALL },
  { key: "RETURN_COMPLETED", source: "returns", group: "Returns", label: "Return completed", description: "A return was completed (refunded).", defaultDelivery: "off", deliveries: ALL },
  { key: "ITEM_UNPUBLISHED", source: "items", group: "Items", label: "Item unpublished", description: "A listing was unpublished, with Walmart's reasons (checked hourly).", defaultDelivery: "immediate", deliveries: ALL },
  { key: "ITEM_REPUBLISHED", source: "items", group: "Items", label: "Item no longer unpublished", description: "An unpublished listing is published again (or no longer listed as unpublished).", defaultDelivery: "off", deliveries: ALL },
  { key: "ITEM_OUT_OF_STOCK", source: "items", group: "Items", label: "Item out of stock", description: "A published listing went out of stock on Walmart (checked hourly).", defaultDelivery: "digest", deliveries: ALL },
  { key: "ITEM_BACK_IN_STOCK", source: "items", group: "Items", label: "Item back in stock", description: "An out-of-stock listing is in stock again.", defaultDelivery: "off", deliveries: ALL },
  { key: "PERFORMANCE_RISK", source: "performance", group: "Performance", label: "Performance at risk", description: "A seller performance metric's risk level got worse (Good → Monitor → Urgent). Checked daily.", defaultDelivery: "immediate", deliveries: ALL },
  { key: "PERFORMANCE_WEEKLY", source: "performance", group: "Performance", label: "Weekly performance scorecard", description: "Every seller performance metric, its rate and risk level, once a week.", defaultDelivery: "immediate", deliveries: ["off", "immediate"] },
  { key: "BUY_BOX_LOST", source: "buybox", group: "Pricing", label: "Buy Box win rate low", description: "A SKU's Buy Box win rate fell below the set percentage, with our price, the Buy Box price and Walmart's suggested price. Checked daily.", defaultDelivery: "off", deliveries: ALL },
] as const satisfies readonly WalmartEventTypeInfo[];

export type WalmartEventType = (typeof WALMART_EVENT_TYPES)[number]["key"];
export const WALMART_EVENT_KEYS = WALMART_EVENT_TYPES.map((t) => t.key) as [WalmartEventType, ...WalmartEventType[]];
export const eventTypeInfo = (key: string): WalmartEventTypeInfo | undefined => WALMART_EVENT_TYPES.find((t) => t.key === key);
export const eventTypeLabel = (key: string) => eventTypeInfo(key)?.label ?? key;

export const WALMART_SOURCES: { key: WalmartSource; label: string }[] = [
  { key: "orders", label: "Orders" },
  { key: "returns", label: "Returns" },
  { key: "items", label: "Items" },
  { key: "performance", label: "Seller performance" },
  { key: "buybox", label: "Buy Box" },
];

/** Seller performance summaries read daily (Insights API). `rate` is the field holding the main rate. */
export const PERFORMANCE_METRICS = [
  { key: "otd", label: "On-time delivery", path: "/v3/insights/performance/otd/summary", rate: "sellerAccountableRate" },
  { key: "lateShipment", label: "Late shipment", path: "/v3/insights/performance/lateShipment/summary", rate: "sellerAccountableRate" },
  { key: "cancellations", label: "Cancellations", path: "/v3/insights/performance/cancellations/summary", rate: "cumulativeRate" },
  { key: "vtr", label: "Valid tracking", path: "/v3/insights/performance/vtr/summary", rate: "cumulativeRate" },
  { key: "itemNotReceived", label: "Item not received", path: "/v3/insights/performance/itemNotReceived/summary", rate: "cumulativeRate" },
  { key: "negativeFeedback", label: "Negative feedback", path: "/v3/insights/performance/negativeFeedback/summary", rate: "cumulativeRate" },
  { key: "returns", label: "Returns", path: "/v3/insights/performance/returns/summary", rate: "cumulativeRate" },
] as const;

export type RiskLevel = "GOOD" | "MONITOR" | "URGENT";
export const RISK_ORDER: Record<RiskLevel, number> = { GOOD: 0, MONITOR: 1, URGENT: 2 };
