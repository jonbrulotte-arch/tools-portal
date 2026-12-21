import { walmartDate } from "@/lib/walmart-comms/client";
import { PERFORMANCE_METRICS, RISK_ORDER, type RiskLevel, type WalmartEventType } from "@/lib/walmart-comms/types";

// Pure: Walmart API responses → events. Each detector copies only order references, SKUs, product names, quantities,
// reasons and dates. Customer names, addresses, phones and emails (in shippingInfo and the return's customer fields)
// are never read, so they can't be stored or emailed.

export type Detail = { label: string; value: string };
export type NewEvent = {
  type: WalmartEventType;
  dedupeKey: string;
  occurredAt: Date;
  title: string;
  po?: string | null;
  customerOrderId?: string | null;
  returnOrderId?: string | null;
  sku?: string | null;
  details: Detail[];
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
/** Walmart wraps single items as objects in some responses and arrays in others. */
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : v && typeof v === "object" ? [obj(v)] : []);
const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());
const detail = (label: string, value: unknown): Detail[] => (str(value) ? [{ label, value: str(value) }] : []);

export const fmtDate = (d: Date | null, timeZone: string) => (d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone }) : "");
export const fmtDateTime = (d: Date | null, timeZone: string) => (d ? `${d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone })}` : "");
/** YYYY-MM-DD in a time zone. */
export const localDate = (d: Date, timeZone: string) => d.toLocaleDateString("en-CA", { timeZone });

// ─── Orders ───────────────────────────────────────────────────

export type OrderLine = { line: string; sku: string; product: string; qty: string; /** Walmart's flag that the customer asked to cancel (the line stays open until we cancel it). */ intentToCancel: boolean; statuses: { status: string; qty: string; reason: string; date: Date | null }[] };
export type Order = { po: string; customerOrderId: string; orderDate: Date | null; shipBy: Date | null; lines: OrderLine[] };

/** GET /v3/orders → our order shape (list.elements.order[], next cursor list.meta.nextCursor). */
export function pickOrders(body: unknown): { rows: Order[]; next: string | null } {
  const list = obj(obj(body).list);
  const rows = arr(obj(list.elements).order).map(
    (o): Order => ({
      po: str(o.purchaseOrderId),
      customerOrderId: str(o.customerOrderId),
      orderDate: walmartDate(o.orderDate),
      // only the ship-by date is read from shippingInfo (the rest is the customer's name and address)
      shipBy: walmartDate(obj(o.shippingInfo).estimatedShipDate),
      lines: arr(obj(o.orderLines).orderLine).map((l) => ({
        line: str(l.lineNumber),
        sku: str(obj(l.item).sku),
        product: str(obj(l.item).productName),
        qty: str(obj(l.orderLineQuantity).amount),
        intentToCancel: l.intentToCancel === true || str(l.intentToCancel).toUpperCase() === "TRUE",
        statuses: arr(obj(l.orderLineStatuses).orderLineStatus).map((st) => ({
          status: str(st.status),
          qty: str(obj(st.statusQuantity).amount),
          reason: str(st.cancellationReason) || str(obj(st).reason),
          date: walmartDate(l.statusDate ?? st.statusDate),
        })),
      })),
    }),
  );
  return { rows: rows.filter((o) => o.po), next: str(obj(list.meta).nextCursor) || null };
}

const linesText = (lines: OrderLine[]) => lines.map((l) => `${l.qty || "?"} × ${l.sku}${l.product ? ` (${l.product})` : ""}`).join("; ");
const hasStatus = (l: OrderLine, status: string) => l.statuses.some((s) => s.status.toLowerCase() === status.toLowerCase());

/** Every cancelled order line, once. */
export function detectCancelled(orders: Order[], now: Date): NewEvent[] {
  const out: NewEvent[] = [];
  for (const o of orders)
    for (const l of o.lines)
      for (const s of l.statuses.filter((x) => x.status.toLowerCase() === "cancelled"))
        out.push({
          type: "ORDER_CANCELLED",
          dedupeKey: `cancel:${o.po}:${l.line}`,
          occurredAt: s.date ?? now,
          title: `PO ${o.po}, line ${l.line} cancelled: ${l.sku}`,
          po: o.po,
          customerOrderId: o.customerOrderId,
          sku: l.sku,
          details: [...detail("Customer order", o.customerOrderId), ...detail("Line", l.line), ...detail("SKU", l.sku), ...detail("Product", l.product), ...detail("Quantity cancelled", s.qty || l.qty), { label: "Reason", value: s.reason || "Walmart gave no reason" }],
        });
  return out;
}

/** Open lines the customer asked to cancel (Walmart's intentToCancel flag), once per line. */
export function detectCancelRequested(orders: Order[], now: Date, timeZone: string): NewEvent[] {
  const out: NewEvent[] = [];
  for (const o of orders)
    for (const l of o.lines) {
      if (!l.intentToCancel || hasStatus(l, "Cancelled") || hasStatus(l, "Shipped") || hasStatus(l, "Delivered")) continue;
      out.push({
        type: "ORDER_CANCEL_REQUESTED",
        dedupeKey: `cancelreq:${o.po}:${l.line}`,
        occurredAt: now,
        title: `PO ${o.po}, line ${l.line}: customer asked to cancel (${l.sku})`,
        po: o.po,
        customerOrderId: o.customerOrderId,
        sku: l.sku,
        details: [
          ...detail("Customer order", o.customerOrderId),
          ...detail("Line", l.line),
          ...detail("SKU", l.sku),
          ...detail("Product", l.product),
          ...detail("Quantity", l.qty),
          ...detail("Status", l.statuses.map((x) => x.status).join(", ")),
          ...detail("Ship by", fmtDate(o.shipBy, timeZone)),
          { label: "Action", value: "Cancel the line in Seller Center with reason Customer requested (CUSTOMER_REQUESTED_SELLER_TO_CANCEL) before it ships." },
        ],
      });
    }
  return out;
}

/** Orders still not acknowledged `hours` after they were placed (they're at risk of auto-cancel). */
export function detectNotAcknowledged(orders: Order[], now: Date, hours: number, timeZone: string): NewEvent[] {
  return orders
    .filter((o) => o.orderDate && now.getTime() - o.orderDate.getTime() >= hours * 3_600_000 && o.lines.some((l) => hasStatus(l, "Created")))
    .map((o) => {
      const lines = o.lines.filter((l) => hasStatus(l, "Created"));
      const age = Math.floor((now.getTime() - o.orderDate!.getTime()) / 3_600_000);
      return {
        type: "ORDER_NOT_ACKNOWLEDGED" as const,
        dedupeKey: `notack:${o.po}`,
        occurredAt: now,
        title: `PO ${o.po} not acknowledged after ${age} hours`,
        po: o.po,
        customerOrderId: o.customerOrderId,
        sku: lines[0]?.sku ?? null,
        details: [...detail("Customer order", o.customerOrderId), { label: "Ordered", value: fmtDateTime(o.orderDate, timeZone) }, ...detail("Ship by", fmtDate(o.shipBy, timeZone)), { label: "Lines", value: linesText(lines) }],
      };
    });
}

/** Acknowledged orders that must ship today or are past their ship-by date: once per order per day. */
export function detectShipDue(orders: Order[], now: Date, timeZone: string): NewEvent[] {
  const today = localDate(now, timeZone);
  const out: NewEvent[] = [];
  for (const o of orders) {
    if (!o.shipBy) continue;
    const due = localDate(o.shipBy, timeZone);
    if (due > today) continue;
    const lines = o.lines.filter((l) => hasStatus(l, "Acknowledged"));
    if (!lines.length) continue;
    out.push({
      type: "ORDER_SHIP_DUE",
      dedupeKey: `shipdue:${o.po}:${today}`,
      occurredAt: now,
      title: due === today ? `PO ${o.po} must ship today` : `PO ${o.po} is past its ship-by date (${fmtDate(o.shipBy, timeZone)})`,
      po: o.po,
      customerOrderId: o.customerOrderId,
      sku: lines[0].sku,
      details: [...detail("Customer order", o.customerOrderId), { label: "Ship by", value: fmtDate(o.shipBy, timeZone) }, { label: "Not shipped", value: linesText(lines) }],
    });
  }
  return out;
}

export function detectCreated(orders: Order[], timeZone: string): NewEvent[] {
  return orders.map((o) => ({
    type: "ORDER_CREATED" as const,
    dedupeKey: `created:${o.po}`,
    occurredAt: o.orderDate ?? new Date(),
    title: `New order PO ${o.po}: ${o.lines.map((l) => l.sku).join(", ")}`,
    po: o.po,
    customerOrderId: o.customerOrderId,
    sku: o.lines[0]?.sku ?? null,
    details: [...detail("Customer order", o.customerOrderId), ...detail("Ordered", fmtDateTime(o.orderDate, timeZone)), ...detail("Ship by", fmtDate(o.shipBy, timeZone)), { label: "Lines", value: linesText(o.lines) }],
  }));
}

// ─── Returns ──────────────────────────────────────────────────

export type ReturnLine = { line: string; po: string; sku: string; product: string; qty: string; reason: string; date: Date | null };
export type ReturnOrder = { id: string; customerOrderId: string; returnDate: Date | null; returnBy: Date | null; lines: ReturnLine[] };
export type ReturnStage = "CREATED" | "DELIVERED" | "COMPLETED";
/** The status filter for each stage on GET /v3/returns. */
export const RETURN_STATUS: Record<ReturnStage, string> = { CREATED: "INITIATED", DELIVERED: "DELIVERED", COMPLETED: "COMPLETED" };

/** GET /v3/returns → our return shape (returnOrders[], next cursor meta.nextCursor). */
export function pickReturns(body: unknown): { rows: ReturnOrder[]; next: string | null } {
  const b = obj(body);
  const rows = arr(b.returnOrders).map(
    (r): ReturnOrder => ({
      id: str(r.returnOrderId),
      customerOrderId: str(r.customerOrderId),
      returnDate: walmartDate(r.returnOrderDate),
      returnBy: walmartDate(r.returnByDate),
      lines: arr(r.returnOrderLines).map((l) => ({
        line: str(l.returnOrderLineNumber),
        po: str(l.purchaseOrderId),
        sku: str(obj(l.item).sku),
        product: str(obj(l.item).productName),
        qty: str(obj(l.quantity).measurementValue),
        reason: str(l.returnReason),
        date: walmartDate(l.statusTime),
      })),
    }),
  );
  return { rows: rows.filter((r) => r.id), next: str(obj(b.meta).nextCursor) || null };
}

const RETURN_TYPE: Record<ReturnStage, WalmartEventType> = { CREATED: "RETURN_CREATED", DELIVERED: "RETURN_DELIVERED", COMPLETED: "RETURN_COMPLETED" };
const RETURN_VERB: Record<ReturnStage, string> = { CREATED: "started", DELIVERED: "delivered to the return center", COMPLETED: "completed" };
const reasonText = (r: string) => r.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());

/** Each line of returns found with a stage's status, once per stage. */
export function detectReturns(returns: ReturnOrder[], stage: ReturnStage, now: Date, timeZone: string): NewEvent[] {
  return returns.flatMap((r) =>
    r.lines.map((l) => ({
      type: RETURN_TYPE[stage],
      dedupeKey: `return:${r.id}:${l.line || "0"}:${stage}`,
      occurredAt: (stage === "CREATED" ? r.returnDate : l.date) ?? now,
      title: `Return ${r.id} ${RETURN_VERB[stage]}: ${l.sku}`,
      po: l.po || null,
      customerOrderId: r.customerOrderId,
      returnOrderId: r.id,
      sku: l.sku,
      details: [...detail("Customer order", r.customerOrderId), ...detail("PO", l.po), ...detail("SKU", l.sku), ...detail("Product", l.product), ...detail("Quantity", l.qty), ...detail("Reason", l.reason && reasonText(l.reason)), ...detail("Return by", fmtDate(r.returnBy, timeZone))],
    })),
  );
}

// ─── Items ────────────────────────────────────────────────────

export type ItemRow = { sku: string; productName: string; publishedStatus: string; unpublishedReasons: string[]; availability: string };

/** GET /v3/items → items (ItemResponse[], next cursor nextCursor). */
export function pickItems(body: unknown): { rows: ItemRow[]; next: string | null } {
  const b = obj(body);
  const rows = arr(b.ItemResponse ?? b.itemResponse).map((i) => ({
    sku: str(i.sku),
    productName: str(i.productName),
    publishedStatus: str(i.publishedStatus).toUpperCase(),
    unpublishedReasons: Array.isArray(obj(i.unpublishedReasons).reason) ? (obj(i.unpublishedReasons).reason as unknown[]).map(str).filter(Boolean) : [],
    availability: str(i.availability),
  }));
  return { rows: rows.filter((r) => r.sku), next: str(b.nextCursor) || null };
}

export type ItemFlags = { sku: string; productName: string | null; unpublished: boolean; unpublishedReasons: string[]; outOfStock: boolean };

/**
 * Compares this hour's unpublished and out-of-stock lists with the last scan's. `stamp` makes each change's key
 * unique (an item can be unpublished, fixed and unpublished again).
 */
export function diffItems(prev: ItemFlags[], unpublished: ItemRow[], outOfStock: ItemRow[], stamp: string, now: Date): { events: NewEvent[]; next: ItemFlags[] } {
  const before = new Map(prev.map((p) => [p.sku, p]));
  const unpub = new Map(unpublished.map((i) => [i.sku, i]));
  // only published items count as out of stock (an unpublished one is already reported)
  const oos = new Map(outOfStock.filter((i) => !i.publishedStatus || i.publishedStatus === "PUBLISHED").map((i) => [i.sku, i]));
  const events: NewEvent[] = [];
  const next: ItemFlags[] = [];
  for (const sku of new Set([...before.keys(), ...unpub.keys(), ...oos.keys()])) {
    const b = before.get(sku);
    const u = unpub.get(sku);
    const o = oos.get(sku);
    const productName = u?.productName || o?.productName || b?.productName || null;
    const base = { sku, occurredAt: now, details: [{ label: "SKU", value: sku }, ...detail("Product", productName)] };
    if (u && !b?.unpublished)
      events.push({ ...base, type: "ITEM_UNPUBLISHED", dedupeKey: `unpub:${sku}:${stamp}`, title: `${sku} unpublished${productName ? `: ${productName}` : ""}`, details: [...base.details, { label: "Reasons", value: u.unpublishedReasons.join("; ") || "Walmart gave no reason" }] });
    if (!u && b?.unpublished) events.push({ ...base, type: "ITEM_REPUBLISHED", dedupeKey: `republished:${sku}:${stamp}`, title: `${sku} is no longer unpublished${productName ? `: ${productName}` : ""}` });
    if (o && !b?.outOfStock) events.push({ ...base, type: "ITEM_OUT_OF_STOCK", dedupeKey: `oos:${sku}:${stamp}`, title: `${sku} out of stock on Walmart${productName ? `: ${productName}` : ""}` });
    if (!o && b?.outOfStock && !u) events.push({ ...base, type: "ITEM_BACK_IN_STOCK", dedupeKey: `instock:${sku}:${stamp}`, title: `${sku} back in stock on Walmart${productName ? `: ${productName}` : ""}` });
    if (u || o) next.push({ sku, productName, unpublished: !!u, unpublishedReasons: u?.unpublishedReasons ?? [], outOfStock: !!o });
  }
  return { events, next };
}

// ─── Buy Box ──────────────────────────────────────────────────

export type BuyBoxRow = { sku: string; winRate: number | null; currentPrice: number | null; buyBoxPrice: number | null; suggestedPrice: number | null; competitorPrice: number | null };
const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
/** A win rate as a percentage (Walmart may give 0–1 or 0–100). */
export const asPercent = (v: number | null) => (v === null ? null : v <= 1 ? Math.round(v * 1000) / 10 : Math.round(v * 10) / 10);

/** POST /v3/price/getPricingInsights → rows and the page count. */
export function pickPricing(body: unknown): { rows: BuyBoxRow[]; totalPages: number } {
  const b = obj(body);
  const rows = arr(b.pricingInsightsResponseList).map((p) => ({
    sku: str(p.sku),
    winRate: asPercent(num(p.buyBoxWinRate)),
    currentPrice: num(p.currentPrice),
    buyBoxPrice: num(p.buyBoxTotalPrice) ?? num(p.buyBoxBasePrice),
    suggestedPrice: num(p.suggestedPrice),
    competitorPrice: num(p.competitorPrice),
  }));
  return { rows: rows.filter((r) => r.sku), totalPages: Number(obj(b.pageContext).totalPages) || 1 };
}

const money = (v: number | null) => (v === null ? "" : `$${v.toFixed(2)}`);

/** SKUs whose win rate fell below `minRate` (%) since the last check: once until they recover. */
export function diffBuyBox(prevLow: Set<string>, rows: BuyBoxRow[], minRate: number, stamp: string, now: Date): { events: NewEvent[]; low: Map<string, number> } {
  const low = new Map<string, number>();
  const events: NewEvent[] = [];
  for (const r of rows) {
    if (r.winRate === null || r.winRate >= minRate) continue;
    low.set(r.sku, r.winRate);
    if (prevLow.has(r.sku)) continue;
    events.push({
      type: "BUY_BOX_LOST",
      dedupeKey: `buybox:${r.sku}:${stamp}`,
      occurredAt: now,
      title: `${r.sku}: Buy Box win rate ${r.winRate}%`,
      sku: r.sku,
      details: [{ label: "SKU", value: r.sku }, { label: "Buy Box win rate", value: `${r.winRate}%` }, ...detail("Our price", money(r.currentPrice)), ...detail("Buy Box price", money(r.buyBoxPrice)), ...detail("Competitor price", money(r.competitorPrice)), ...detail("Walmart's suggested price", money(r.suggestedPrice))],
    });
  }
  return { events, low };
}

// ─── Seller performance ───────────────────────────────────────

export type MetricSummary = { metric: string; label: string; rate: number | null; risk: RiskLevel | null; standard: string };
const RISK_LABEL: Record<RiskLevel, string> = { GOOD: "Good", MONITOR: "Monitor", URGENT: "Urgent" };
export const riskLabel = (r: RiskLevel | null) => (r ? RISK_LABEL[r] : "Unknown");

export function pickMetric(metric: (typeof PERFORMANCE_METRICS)[number], body: unknown): MetricSummary {
  const p = obj(obj(body).payload ?? body);
  const risk = str(p.performanceRiskLevel).toUpperCase();
  return { metric: metric.key, label: metric.label, rate: num(p[metric.rate]) ?? num(p.overallRate) ?? num(p.cumulativeRate), risk: risk in RISK_ORDER ? (risk as RiskLevel) : null, standard: str(p.performanceStandard) };
}

const rateText = (m: MetricSummary) => (m.rate === null ? "" : `${Math.round(m.rate * 100) / 100}%`);

/** Metrics whose risk level got worse than last time (a first reading counts as from Good). */
export function detectPerformanceRisk(prev: Record<string, RiskLevel>, metrics: MetricSummary[], day: string, now: Date): NewEvent[] {
  return metrics
    .filter((m) => m.risk && RISK_ORDER[m.risk] > RISK_ORDER[prev[m.metric] ?? "GOOD"])
    .map((m) => ({
      type: "PERFORMANCE_RISK" as const,
      dedupeKey: `perf:${m.metric}:${m.risk}:${day}`,
      occurredAt: now,
      title: `${m.label}: ${riskLabel(m.risk)}${rateText(m) ? ` (${rateText(m)})` : ""}`,
      details: [{ label: "Metric", value: m.label }, ...detail("Rate (last 30 days)", rateText(m)), { label: "Risk level", value: `${riskLabel(prev[m.metric] ?? null)} → ${riskLabel(m.risk)}` }, ...detail("Walmart's standard", m.standard)],
    }));
}

export function weeklyScorecard(metrics: MetricSummary[], day: string, now: Date): NewEvent {
  const worst = metrics.reduce<RiskLevel | null>((w, m) => (m.risk && (!w || RISK_ORDER[m.risk] > RISK_ORDER[w]) ? m.risk : w), null);
  return {
    type: "PERFORMANCE_WEEKLY",
    dedupeKey: `weekly:${day}`,
    occurredAt: now,
    title: `Weekly performance scorecard: ${worst === "URGENT" ? "action needed" : worst === "MONITOR" ? "some metrics to watch" : "all good"}`,
    details: metrics.map((m) => ({ label: m.label, value: [rateText(m), riskLabel(m.risk)].filter(Boolean).join(" · ") })),
  };
}
