"use client";

import { AlertTriangle, Info } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { TableWrap, Th, Td, Tr } from "@/components/ui/table";
import { cn, formatDateTime } from "@/lib/utils";
import type { BlendDetail, BlendSummary } from "@/lib/shipping/blended-view";
import { uspsFeeReason, type UspsFee } from "@/lib/shipping/dims";
import { pendingAsOurs } from "@/lib/shipping/carrier-labels";
import { BlendShipmentsDrill } from "@/components/shipping/blend-shipments";
import { InfoTip } from "@/components/ui/info-tip";
import { BLEND_HELP, RATES_HELP } from "@/components/shipping/help-text";

const money = (v: number | null) => (v == null ? "—" : `$${v.toFixed(2)}`);
const pct = (v: number) => `${Math.round(v * 100)}%`;
/** Above a quote table: live USPS quotes include the box's nonstandard fee, so Diff compares them with the chart plus it. */
export function UspsFeeQuoteNote({ fee }: { fee: UspsFee | null | undefined }) {
  if (!fee || fee.total <= 0) return null;
  return (
    <p className="text-sm text-gray-600">
      <Info className="inline h-4 w-4 mr-1 text-blue-600 -mt-0.5" />
      USPS quotes include the {money(fee.total)} nonstandard fee ({uspsFeeReason(fee)}); Diff compares them with the chart plus that fee.
      <InfoTip label="USPS nonstandard fee in the quotes">{RATES_HELP.feeNote}</InfoTip>
    </p>
  );
}
const BASIS_BADGE: Record<string, { label: string; variant: "success" | "secondary" | "warning" | "default" }> = {
  shipments: { label: "Own shipments", variant: "success" },
  "few-shipments": { label: "Few shipments", variant: "warning" },
  "stock-one": { label: "One warehouse", variant: "warning" },
  "stock-both": { label: "Most stock", variant: "warning" },
  company: { label: "Company split", variant: "secondary" },
};

/** Warehouse split as "LV 21% · GV 79%" (codes, in Settings order). */
export function shareLine(shares: Record<string, number>, origins: { code: string }[]) {
  return origins
    .filter((o) => (shares[o.code] ?? 0) > 0)
    .map((o) => `${o.code} ${pct(shares[o.code])}`)
    .join(" · ");
}

/** The Products table cell: the cost, the warehouse split and how it was decided (range on hover). */
export function BlendedCell({ b, origins }: { b: BlendSummary | null; origins: { code: string }[] }) {
  if (!b) return <span className="text-gray-400" title="Needs a processed cost report">—</span>;
  const basis = BASIS_BADGE[b.basis];
  return (
    <div className="whitespace-nowrap" title={`${b.label}. Range: ${money(b.best)} (nearest zone) to ${money(b.worst)} (furthest).${b.incomplete ? " Some zones had no price." : ""}`}>
      <span className={cn("tabular-nums font-semibold", b.incomplete ? "text-amber-700" : "text-gray-900")}>{money(b.cost)}</span>
      {b.incomplete && <AlertTriangle className="inline h-3.5 w-3.5 ml-1 text-amber-600" aria-label="incomplete" />}
      <span className="block text-xs text-gray-500">
        {shareLine(b.shares, origins)} {basis && <Badge variant={basis.variant} className="ml-1 px-1.5 py-0 text-[10px]">{basis.label}</Badge>}
      </span>
    </div>
  );
}

/** Full explanation: cost, range, basis, stock and shipments, and the cells it was built from. */
export function BlendedPanel({ b, origins, showCells = true }: { b: BlendDetail; origins: { code: string; name: string }[]; showCells?: boolean }) {
  const name = (c: string) => origins.find((o) => o.code === c)?.name ?? c;
  const collect = b.shipmentCarriers?.["UPS collect"] ?? 0;
  const { pending, rate: pendingRate } = pendingAsOurs(b.shipmentCarriers);
  const zones = [...new Set(b.cells.map((c) => c.zone))].sort((x, y) => x - y);
  const used = origins.filter((o) => b.cells.some((c) => c.origin === o.code));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
        <div>
          <p className="text-sm text-gray-500">
            Blended shipping cost per unit
            <InfoTip label="Blended shipping cost per unit">{BLEND_HELP.cost}</InfoTip>
          </p>
          <p className={cn("text-3xl font-bold tabular-nums", b.incomplete ? "text-amber-700" : "text-gray-900")}>{money(b.cost)}</p>
          {b.expedited?.method === "net" && (b.expedited.credit > 0 || b.expedited.source === "channels") && (
            <p className="text-xs text-gray-500" title="Settings → Blended cost method → Shipments the customer paid to expedite">
              Carrier cost {money(b.gross)} less {money(b.expedited.credit)} customers paid to expedite
              {b.expedited.source === "product"
                ? ` (from this product's ${b.expedited.shipments} shipments in the cost report)`
                : b.expedited.source === "channels"
                  ? ` (from its channels ${b.period ? `in ${b.period}` : "last month"}: ${(b.expedited.channels ?? []).map((c) => `${c.name} ${c.shipments} at ${c.rate == null ? "the warehouse rate" : money(c.rate)}`).join(", ")})`
                  : " (from its warehouses' packages at this weight)"}
              <InfoTip label="Less what customers paid to expedite">{BLEND_HELP.netOfExpedited}</InfoTip>
            </p>
          )}
        </div>
        <div>
          <p className="text-sm text-gray-500">
            Range
            <InfoTip label="Range">{BLEND_HELP.range}</InfoTip>
          </p>
          <p className="text-lg tabular-nums text-gray-900">
            {money(b.best)} – {money(b.worst)}
          </p>
          <p className="text-xs text-gray-500">nearest zone – furthest zone</p>
        </div>
        <div>
          <p className="text-sm text-gray-500">
            Warehouse split
            <InfoTip label="Warehouse split">{BLEND_HELP.split}</InfoTip>
          </p>
          <p className="text-lg text-gray-900">
            {origins
              .filter((o) => (b.shares[o.code] ?? 0) > 0)
              .map((o) => `${name(o.code)} ${pct(b.shares[o.code])}`)
              .join(" · ")}
          </p>
        </div>
      </div>
      <p className="text-sm text-gray-700">
        <Info className="inline h-4 w-4 mr-1 text-blue-600 -mt-0.5" />
        {b.label}.
        <InfoTip label="How the warehouse split was decided">{BLEND_HELP.basis}</InfoTip>
      </p>
      <p className="text-sm text-gray-700">
        Carrier:{" "}
        {b.carrier.source === "product" && b.carrier.shipments
          ? `${pct(b.carrier.shipments.usps / (b.carrier.shipments.usps + b.carrier.shipments.ups))} USPS, ${pct(b.carrier.shipments.ups / (b.carrier.shipments.usps + b.carrier.shipments.ups))} UPS, from this product's own ${Math.round(b.carrier.shipments.usps + b.carrier.shipments.ups)} shipments ${b.period ? `in ${b.period}` : "last month"}`
          : Object.entries(b.carrier.uspsShare)
              .map(([o, s]) =>
                b.carrier.method === "cheapest" || s == null
                  ? `${name(o)} on the cheaper of UPS and USPS${b.carrier.method === "actual-mix" ? " (no shipments at this weight to go by)" : ""}`
                  : `${name(o)} ${pct(s)} USPS, ${pct(1 - s)} UPS (what it shipped at this weight)`,
              )
              .join(" · ")}
        {Object.values(b.carrier.upsUplift).some((v) => v > 0) &&
          `. UPS includes surcharges: ${Object.entries(b.carrier.upsUplift)
            .filter(([, v]) => v > 0)
            .map(([o, v]) => `+${Math.round(v * 1000) / 10}% ${name(o)}`)
            .join(", ")}`}
        .
        <InfoTip label="Carrier">{BLEND_HELP.carrier}</InfoTip>
        {Object.values(b.carrier.upsUplift).some((v) => v > 0) && <InfoTip label="UPS surcharges">{BLEND_HELP.surcharges}</InfoTip>}
      </p>
      {b.uspsFee && b.uspsFee.total > 0 && (
        <p className="text-sm text-gray-700">
          USPS nonstandard fee {money(b.uspsFee.total)} ({uspsFeeReason(b.uspsFee)}):{" "}
          {b.uspsFeeAddedTo
            ? `already in the live USPS quotes; added to ${b.uspsFeeAddedTo} USPS price${b.uspsFeeAddedTo === 1 ? "" : "s"} from the rate chart (no live quote).`
            : "already in the live USPS quotes."}
          <InfoTip label="USPS nonstandard fee">{BLEND_HELP.uspsFee}</InfoTip>
        </p>
      )}
      {b.understates && (
        <Alert variant="warning">
          Simple version: this product is assumed to ship every order from one warehouse, including to customers the other warehouse usually serves. This estimate uses that warehouse&apos;s usual zone mix, so it may be low.
        </Alert>
      )}
      {b.incomplete && <Alert variant="warning">Only {pct(b.coverage)} of the weighting had a price (some zones are over a carrier&apos;s limit or failed), so treat this cost with care.</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        {origins.map((o) => (
          <div key={o.code} className="rounded-lg border border-gray-200 p-3 text-sm">
            <p className="font-medium text-gray-900">{o.name}</p>
            <p className="text-gray-600">
              <InfoTip label="Stock" className="ml-0 mr-1">{BLEND_HELP.stock}</InfoTip>
              Stock: {b.stock[o.code] ? `${b.stock[o.code].onHand.toLocaleString()} on hand${b.stock[o.code].allocated ? ` (${b.stock[o.code].allocated.toLocaleString()} allocated)` : ""}` : "—"}
            </p>
            <p className="text-gray-600">
              <InfoTip label="Shipments" className="ml-0 mr-1">{BLEND_HELP.shipments}</InfoTip>
              Shipments {b.period ? `in ${b.period}` : "last month"} (UPS and USPS): {(b.shipments[o.code] ?? 0).toLocaleString()}
            </p>
          </div>
        ))}
      </div>
      <p className="text-xs text-gray-500">
        <InfoTip label="About this data" className="ml-0 mr-1">{BLEND_HELP.footnote}</InfoTip>
        {b.inventoryAsOf ? `Mango inventory read ${formatDateTime(b.inventoryAsOf)}` : "No Mango inventory read yet"}
        {b.otherShipments ? `; ${b.otherShipments} other shipment${b.otherShipments === 1 ? "" : "s"} not placed in a warehouse (FedEx, freight, or not in an imported cost report yet)` : ""}
        {collect > 0 && `. Not counted: ${collect} UPS collect/third-party shipment${collect === 1 ? "" : "s"} (shipped on the customer's account)`}
        {b.expeditedShipments > 0 &&
          (b.expedited?.method === "exclude"
            ? `. Not in the carrier split: ${b.expeditedShipments} shipment${b.expeditedShipments === 1 ? "" : "s"} the customer paid to expedite`
            : `. ${b.expeditedShipments} shipment${b.expeditedShipments === 1 ? "" : "s"} the customer paid to expedite count${b.expeditedShipments === 1 ? "s" : ""} like any order${b.expedited?.method === "net" ? ", less what the customer paid" : ""}`)}
        {b.channels &&
          (b.channels.applied
            ? `. Counting only ${b.channels.include.join(", ")}: ${b.channels.kept.toLocaleString()} of ${b.channels.total.toLocaleString()} packages in the cost report${b.channels.otherShipments ? `, and ${b.channels.otherShipments} of this product's shipments from other channels left out` : ""}${b.channels.listMissing ? " (read inventory again to apply it to this product's own shipments)" : ""}`
            : `. The channel filter isn't applied: ${b.channels.reason === "reimport" ? "import the cost report again so its USPS labels get their channel" : b.channels.reason === "no-match" ? "none of the ticked channels is in the cost report (check them in Settings)" : "import the cost report again so its packages are kept one by one"}`)}
        {pending > 0 &&
          `. ${pending} recent UPS shipment${pending === 1 ? " isn't" : "s aren't"} invoiced yet, so ${pending === 1 ? "it counts" : "they count"} ${
            pendingRate == null ? "as ours" : `at this product's own rate (about ${Math.round(pending * pendingRate * 10) / 10})`
          }`}
        {b.inventoryError ? `. Last read failed: ${b.inventoryError}` : ""}. Zone mix and residential share from the cost report
        {b.mixFrom.dateFrom ? ` ${formatDateTime(b.mixFrom.dateFrom).split(",")[0]} – ${formatDateTime(b.mixFrom.dateTo ?? b.mixFrom.dateFrom).split(",")[0]}` : ""}.
      </p>
      {showCells && used.length > 0 && (
        <TableWrap>
          <thead>
            <tr>
              <Th>
                Warehouse
                <InfoTip label="Cost per warehouse and zone">{BLEND_HELP.zoneTable}</InfoTip>
              </Th>
              {zones.map((z) => (
                <Th key={z} className="text-right">
                  Zone {z}
                  <InfoTip label={`Zone ${z}`}>
                    {BLEND_HELP.zone} The small figure under each cost: {BLEND_HELP.ofOrders.charAt(0).toLowerCase() + BLEND_HELP.ofOrders.slice(1)}
                  </InfoTip>
                </Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {used.map((o) => (
              <Tr key={o.code}>
                <Td className="whitespace-nowrap font-medium">{o.name}</Td>
                {zones.map((z) => {
                  const c = b.cells.find((x) => x.origin === o.code && x.zone === z);
                  return (
                    <Td key={z} className="text-right tabular-nums">
                      {c ? (
                        <>
                          {money(c.cost)}
                          <span className="block text-xs text-gray-500">{pct(c.weight)} of orders</span>
                        </>
                      ) : (
                        <span className="text-gray-300">—</span>
                      )}
                    </Td>
                  );
                })}
              </Tr>
            ))}
          </tbody>
        </TableWrap>
      )}
      {b.drill && <BlendShipmentsDrill drill={b.drill} origins={origins} shares={b.shares} productSplit={b.carrier.source === "product"} />}
    </div>
  );
}
