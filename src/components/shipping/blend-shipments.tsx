"use client";

import { useState } from "react";
import { InfoTip } from "@/components/ui/info-tip";
import { DRILL_HELP } from "@/components/shipping/help-text";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { TableWrap, Th, Td, Tr, EmptyRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";
import type { BlendShipments, ProductShipment, WarehouseBand } from "@/lib/shipping/blended-shipments";
import type { BlendDrill } from "@/lib/shipping/blended-view";

// The drill-down under a blended cost: the shipments it was worked out from, so a cost that looks high can be traced
// to the product's own orders, or to its warehouse's habits at this weight.

const money = (v: number | null) => (v == null ? "—" : `$${v.toFixed(2)}`);
const pct = (v: number) => `${Math.round(v * 100)}%`;
const day = (iso: string | null) => (iso ? formatDateTime(iso).split(",")[0] : "—");
const n = (v: number) => v.toLocaleString();

/** The expedited badge, worded for how these packages count (Settings → Blended cost method). */
function ExpeditedBadge({ paid, method }: { paid: number; method: BlendShipments["expedited"] }) {
  const [text, title] =
    method === "net"
      ? [`Expedited: customer paid ${money(paid)} (taken off)`, "The customer paid freight to expedite: it counts like any order, and what they paid comes off the cost"]
      : method === "full"
        ? [`Expedited: customer paid ${money(paid)}`, "The customer paid freight to expedite: it counts like any order, at the full cost"]
        : [`Expedited (${money(paid)}): not in carrier mix`, "The customer paid freight to expedite: it counts for the warehouse split, not the carrier mix"];
  return (
    <Badge variant="secondary" className="ml-1" title={title}>
      {text}
    </Badge>
  );
}

const COUNTED: Record<ProductShipment["counted"], { label: string; variant: "success" | "secondary" | "warning" | "default"; title: string }> = {
  ours: { label: "Counted", variant: "success", title: "Shipped and paid by us" },
  pending: { label: "Not invoiced yet", variant: "warning", title: "Not on an imported UPS invoice yet: counted at this product's own rate" },
  collect: { label: "Collect: not counted", variant: "secondary", title: "Billed to the customer's or a third party's UPS account: they chose the carrier" },
  "not-placed": { label: "Not placed", variant: "secondary", title: "FedEx, freight, or not in an imported cost report yet" },
  "other-channel": { label: "Other channel: not counted", variant: "secondary", title: "The channel filter (Settings) doesn't count this channel" },
  "not-in-report": { label: "Not in a cost report yet", variant: "secondary", title: "Shipped after the newest cost report ends, so its channel isn't known yet: counted once a newer cost report is imported" },
};

const SOURCE: Record<string, { label: string; title: string }> = {
  report: { label: "Cost report", title: "A box of an order in the cost report whose items include this product" },
  search: { label: "Order search", title: "A box of an order in the cost report; its items came from Mango's order search" },
  inventory: { label: "Inventory page", title: "From Mango's inventory page: shipped after the cost report ends, or billed collect (the report keeps only what we paid for)" },
};

function ProductShipments({ data, name }: { data: BlendShipments; name: (c: string) => string }) {
  const list = data.product.shipments;
  const count = (k: ProductShipment["counted"]) => list.filter((s) => s.counted === k).length;
  const pending = count("pending");
  const fromSource = (k: string) => list.filter((s) => (s.source ?? "inventory") === k).length;
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold text-gray-900">This product&apos;s shipments {data.product.period ? `(${data.product.period}, plus newer ones from Mango)` : "last month"}</h4>
      {!data.product.listKept ? (
        <Alert variant="info">This product&apos;s inventory was read before shipments were kept one by one. Read inventory again (Products → Read inventory now, or wait for the nightly read) to list them.</Alert>
      ) : (
        <>
          <p className="text-xs text-gray-500">
            {data.product.period
              ? `${n(list.length)}: ${n(fromSource("report") + fromSource("search"))} boxes of cost report orders with this product${fromSource("search") ? ` (${n(fromSource("search"))} found with Mango's order search)` : ""}${fromSource("inventory") ? `, ${n(fromSource("inventory"))} from Mango's inventory page${data.product.readAt ? ` (read ${formatDateTime(data.product.readAt)})` : ""}` : ""}`
              : `${n(list.length)} in Mango${data.product.readAt ? ` (read ${formatDateTime(data.product.readAt)})` : ""}`}
            : {n(count("ours"))} counted as ours
            {pending ? `, ${n(pending)} not invoiced yet (counted at ${data.product.pendingRate == null ? "100%" : pct(data.product.pendingRate)})` : ""}
            {count("collect") ? `, ${n(count("collect"))} collect/third-party (not counted)` : ""}
            {count("other-channel") ? `, ${n(count("other-channel"))} from channels the filter doesn't count` : ""}
            {count("not-in-report") ? `, ${n(count("not-in-report"))} not in a cost report yet` : ""}
            {count("not-placed") ? `, ${n(count("not-placed"))} not placed in a warehouse` : ""}. Paid, zone and weight come from the cost report when the package is in it.
          </p>
          <TableWrap className="[&_td]:px-2.5 [&_th]:px-2.5 [&_td]:text-xs">
            <thead>
              <tr>
                <Th>Shipped<InfoTip label="Shipped">{DRILL_HELP.shipped}</InfoTip></Th>
                <Th>Channel<InfoTip label="Channel">{DRILL_HELP.channel}</InfoTip></Th>
                <Th>Customer PO<InfoTip label="Customer PO">{DRILL_HELP.po}</InfoTip></Th>
                <Th>SO<InfoTip label="SO">{DRILL_HELP.so}</InfoTip></Th>
                <Th>Tracking<InfoTip label="Tracking">{DRILL_HELP.tracking}</InfoTip></Th>
                <Th>Warehouse<InfoTip label="Warehouse">{DRILL_HELP.warehouse}</InfoTip></Th>
                <Th>Carrier<InfoTip label="Carrier">{DRILL_HELP.carrier}</InfoTip></Th>
                <Th>Counted<InfoTip label="Counted">{DRILL_HELP.counted}</InfoTip></Th>
                <Th>Source<InfoTip label="Source">{DRILL_HELP.source}</InfoTip></Th>
                <Th className="text-right">
                  Qty
                  <InfoTip label="Qty">{DRILL_HELP.units}</InfoTip>
                </Th>
                <Th className="text-right">Zone<InfoTip label="Zone">{DRILL_HELP.zone}</InfoTip></Th>
                <Th className="text-right">Billed lb<InfoTip label="Billed lb">{DRILL_HELP.billed}</InfoTip></Th>
                <Th className="text-right">Paid<InfoTip label="Paid">{DRILL_HELP.paid}</InfoTip></Th>
                <Th>Other items in the order<InfoTip label="Other items in the order">{DRILL_HELP.other}</InfoTip></Th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <Tr key={s.tracking}>
                  <Td className="whitespace-nowrap">{s.shipDate?.slice(0, 10) || s.orderDate?.slice(0, 10) || "—"}</Td>
                  <Td>{s.channel ?? "—"}</Td>
                  <Td className="whitespace-nowrap">{s.po ?? "—"}</Td>
                  <Td className="whitespace-nowrap">{s.so ?? "—"}</Td>
                  <Td className="whitespace-nowrap font-mono text-xs">{s.tracking}</Td>
                  <Td className="whitespace-nowrap">{s.origin ? name(s.origin) : "—"}</Td>
                  <Td className="whitespace-nowrap">{s.kind?.startsWith("UPS") ? "UPS" : s.kind ?? s.carrier ?? "—"}</Td>
                  <Td className="whitespace-nowrap">
                    <Badge variant={COUNTED[s.counted].variant} title={COUNTED[s.counted].title}>
                      {COUNTED[s.counted].label}
                    </Badge>
                    {s.customerFreight != null && s.counted !== "other-channel" && s.counted !== "collect" && <ExpeditedBadge paid={s.customerFreight} method={data.expedited} />}
                  </Td>
                  <Td className="whitespace-nowrap text-gray-500" title={SOURCE[s.source ?? "inventory"].title}>
                    {SOURCE[s.source ?? "inventory"].label}
                  </Td>
                  <Td className="text-right tabular-nums">{s.qty ?? "—"}</Td>
                  <Td className="text-right tabular-nums">{s.zone ?? "—"}</Td>
                  <Td className="text-right tabular-nums">{s.billedWeight ?? "—"}</Td>
                  <Td className="text-right tabular-nums" title={s.uspsFee ? `Mango's cost ${money((s.paid ?? 0) - s.uspsFee)} plus the ${money(s.uspsFee)} USPS nonstandard fee, which isn't in Mango's cost` : undefined}>
                    {money(s.paid)}
                    {s.uspsFee ? <span className="block whitespace-nowrap text-xs text-gray-500">incl. {money(s.uspsFee)} fee</span> : null}
                  </Td>
                  <Td className="max-w-[12rem] truncate text-xs text-gray-500" title={s.otherItems.join(", ")}>
                    {s.otherItems.length ? s.otherItems.join(", ") : "—"}
                  </Td>
                </Tr>
              ))}
              {!list.length && <EmptyRow colSpan={14}>{data.product.period ? "No shipments in the cost report or since." : "No shipments last month."}</EmptyRow>}
            </tbody>
          </TableWrap>
        </>
      )}
    </div>
  );
}

function Warehouse({ w, report, packagesKept, productSplit, counting, expedited }: { w: WarehouseBand; report: BlendShipments["report"]; packagesKept: boolean; productSplit: boolean; counting: string[] | null; expedited: BlendShipments["expedited"] }) {
  const [allChannels, setAllChannels] = useState(false);
  const total = w.usps + w.ups;
  const c = w.charges;
  const channels = allChannels ? w.byChannel : w.byChannel.slice(0, 10);
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold text-gray-900">
        {w.name}: our packages {w.band === "Under 1 lb" ? "under 1 lb" : `at ${w.band}`} in the cost report{report?.from ? ` (${day(report.from)} – ${day(report.to)})` : ""}
      </h4>
      {counting && <p className="text-xs text-gray-500">Channel filter on: counting only {counting.join(", ")}. Other channels are listed below for reference, greyed out.</p>}
      <ul className="list-disc space-y-1 pl-5 text-sm text-gray-700">
        <li>
          <span className="font-medium">Carrier mix:</span>{" "}
          {productSplit ? "not used for this product (it has enough shipments of its own). " : ""}
          {n(w.usps)} USPS and {n(w.ups)} UPS packages{total ? ` (${pct(w.usps / total)} USPS)` : ""}.{" "}
          {w.shareFrom === "warehouse"
            ? `The blended cost uses ${w.uspsShare == null ? "—" : pct(w.uspsShare)} USPS here.`
            : w.shareFrom === "company"
              ? `Fewer than 20 here, so the company's split at this weight is used: ${w.uspsShare == null ? "—" : pct(w.uspsShare)} USPS.`
              : "No packages at this weight anywhere, so the cheaper carrier is used."}{" "}
          Average paid: USPS {money(w.uspsPaid)}, UPS {money(w.upsPaid)}.
        </li>
        <li>
          <span className="font-medium">UPS surcharge ratio ({w.surchargeBand}):</span> +{Math.round(w.ratio * 1000) / 10}%
          {c && c.packages
            ? `, from ${n(c.packages)} UPS packages: other charges $${n(Math.round(c.other))} against freight $${n(Math.round(c.freight))}, fuel $${n(Math.round(c.fuel))}, residential $${n(Math.round(c.residential))} and handling by weight $${n(Math.round(c.weightHandling))}.`
            : "."}
        </li>
        {expedited === "net" && (
          <li>
            <span className="font-medium">Paid by customers to expedite:</span> {money(w.customerPaid)} per package at this weight, all counted channels. What comes off the cost is per channel (the last column), by the product&apos;s own channels last month, or its own figure when it has 5 or more shipments in the cost report.
          </li>
        )}
      </ul>
      {!packagesKept ? (
        <Alert variant="info">The newest cost report was processed before packages were kept one by one. Import or upload it again to list them.</Alert>
      ) : (
        <>
          <TableWrap>
            <thead>
              <tr>
                <Th>Channel or marketplace<InfoTip label="Channel or marketplace">{DRILL_HELP.channel}</InfoTip></Th>
                <Th className="text-right">USPS<InfoTip label="USPS">{DRILL_HELP.chUsps}</InfoTip></Th>
                <Th className="text-right">UPS<InfoTip label="UPS">{DRILL_HELP.chUps}</InfoTip></Th>
                <Th className="text-right">USPS share<InfoTip label="USPS share">{DRILL_HELP.chShare}</InfoTip></Th>
                <Th className="text-right">Avg paid USPS<InfoTip label="Avg paid USPS">{DRILL_HELP.chAvgUsps}</InfoTip></Th>
                <Th className="text-right">Avg paid UPS<InfoTip label="Avg paid UPS">{DRILL_HELP.chAvgUps}</InfoTip></Th>
                {expedited === "net" && (
                  <Th className="text-right">
                    Paid to expedite / pkg
                    <InfoTip label="Paid to expedite / pkg">{DRILL_HELP.chExpedite}</InfoTip>
                  </Th>
                )}
              </tr>
            </thead>
            <tbody>
              {channels.map((r) => (
                <Tr key={r.channel} className={r.counted ? undefined : "text-gray-400"}>
                  <Td className="max-w-[14rem] truncate" title={r.channel}>
                    {r.channel}
                    {!r.counted && <span className="ml-1 text-xs">(not counted)</span>}
                  </Td>
                  <Td className="text-right tabular-nums">{n(r.usps)}</Td>
                  <Td className="text-right tabular-nums">{n(r.ups)}</Td>
                  <Td className="text-right tabular-nums">{pct(r.usps / Math.max(1, r.usps + r.ups))}</Td>
                  <Td className="text-right tabular-nums">{money(r.uspsPaid)}</Td>
                  <Td className="text-right tabular-nums">{money(r.upsPaid)}</Td>
                  {expedited === "net" && <Td className="text-right tabular-nums">{money(r.customerPaid)}</Td>}
                </Tr>
              ))}
              {!channels.length && <EmptyRow colSpan={expedited === "net" ? 7 : 6}>No packages at this weight.</EmptyRow>}
            </tbody>
          </TableWrap>
          {w.byChannel.length > 10 && (
            <button type="button" className="text-xs text-blue-600 hover:underline" onClick={() => setAllChannels(!allChannels)}>
              {allChannels ? "Show fewer" : `Show all ${w.byChannel.length} channels`}
            </button>
          )}
          <details className="rounded-lg border border-gray-200 bg-white">
            <summary className="cursor-pointer px-4 py-2 text-sm font-medium text-gray-700">
              Packages, newest first{total > w.packages.length ? ` (the ${n(w.packages.length)} most recent of ${n(total)})` : ""}
            </summary>
            <div className="border-t border-gray-200">
              <TableWrap className="rounded-none border-0 [&_td]:px-2.5 [&_th]:px-2.5 [&_td]:text-xs">
                <thead>
                  <tr>
                    <Th>Shipped<InfoTip label="Shipped">{DRILL_HELP.shipped}</InfoTip></Th>
                    <Th>Tracking<InfoTip label="Tracking">{DRILL_HELP.tracking}</InfoTip></Th>
                    <Th>Channel<InfoTip label="Channel">{DRILL_HELP.channel}</InfoTip></Th>
                    <Th>Customer PO<InfoTip label="Customer PO">{DRILL_HELP.po}</InfoTip></Th>
                    <Th>Carrier<InfoTip label="Carrier">{DRILL_HELP.carrier}</InfoTip></Th>
                    <Th className="text-right">Zone<InfoTip label="Zone">{DRILL_HELP.zone}</InfoTip></Th>
                    <Th className="text-right">Actual / billed lb<InfoTip label="Actual / billed lb">{DRILL_HELP.actualBilled}</InfoTip></Th>
                    <Th className="text-right">Paid<InfoTip label="Paid">{DRILL_HELP.paid}</InfoTip></Th>
                  </tr>
                </thead>
                <tbody>
                  {w.packages.map((p) => (
                    <Tr key={p.tracking}>
                      <Td className="whitespace-nowrap">{day(p.shippedAt)}</Td>
                      <Td className="whitespace-nowrap font-mono text-xs">{p.tracking}</Td>
                      <Td className="max-w-[10rem] truncate">{p.channel ?? "—"}</Td>
                      <Td className="whitespace-nowrap">{p.po ?? "—"}</Td>
                      <Td className="min-w-[8rem]">
                        {p.carrier}
                        {p.carrier === "UPS" && <span className="ml-1 text-xs text-gray-500">{p.service === "GROUND_RES" ? "Res" : "Com"}</span>}
                        {p.customerFreight != null && <ExpeditedBadge paid={p.customerFreight} method={expedited} />}
                      </Td>
                      <Td className="text-right tabular-nums">{p.zone}</Td>
                      <Td className="whitespace-nowrap text-right tabular-nums">
                        {p.actualWeight ?? "?"} / {p.billedWeight}
                      </Td>
                      <Td className="text-right tabular-nums">{money(p.cost)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </TableWrap>
            </div>
          </details>
        </>
      )}
    </div>
  );
}

export function BlendShipmentsDrill({ drill, origins, shares, productSplit }: { drill: BlendDrill; origins: { code: string; name: string }[]; shares: Record<string, number>; productSplit: boolean }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<BlendShipments | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const name = (c: string) => origins.find((o) => o.code === c)?.name ?? c;
  const used = Object.keys(shares).filter((c) => shares[c] > 0);
  if (!drill.partNumber) return null;

  async function toggle() {
    setOpen(!open);
    if (open || data) return;
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ part: drill.partNumber!, origins: used.join(",") });
      if (drill.weights?.ups) q.set("ups", String(drill.weights.ups));
      if (drill.weights?.usps) q.set("usps", String(drill.weights.usps));
      if (drill.dims) for (const k of ["length", "width", "height"] as const) q.set(k, String(drill.dims[k]));
      setData(await apiFetch<BlendShipments>(`/api/tools/shipping-rates/blended-shipments?${q}`));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1">
        <Button variant="outline" size="sm" onClick={toggle} aria-expanded={open}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          {open ? "Hide the shipments behind this cost" : "Show the shipments behind this cost"}
        </Button>
        <InfoTip label="The shipments behind this cost">{DRILL_HELP.toggle}</InfoTip>
      </div>
      {open && error && <Alert>{error}</Alert>}
      {open && data && (
        <div className="space-y-6 rounded-lg border border-gray-200 bg-gray-50 p-4">
          <ProductShipments data={data} name={name} />
          {data.warehouses.map((w) => (
            <Warehouse key={w.origin} w={w} report={data.report} packagesKept={data.packagesKept} productSplit={productSplit} counting={data.channels} expedited={data.expedited} />
          ))}
          {!data.warehouses.length && <p className="text-sm text-gray-500">No cost report or billable weight to show the warehouse packages for.</p>}
        </div>
      )}
    </div>
  );
}
