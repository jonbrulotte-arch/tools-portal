"use client";

import { billable } from "@/lib/shipping/dims";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, Download, Loader2, Play, Search, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableWrap, Th, Td, Tr, EmptyRow } from "@/components/ui/table";
import { CarrierBadge, cheaper, ProductRatesTable, type RateRow } from "@/components/shipping/product-rates-table";
import { apiFetch } from "@/lib/client-fetch";
import { cn, formatDateTime } from "@/lib/utils";
import { duration, elapsedMs, pace } from "@/lib/format-duration";
import type { ProductPage } from "@/lib/shipping/product-rates-view";
import type { BlendDetail } from "@/lib/shipping/blended-view";
import type { InventoryStatus } from "@/lib/shipping/mango-inventory";
import type { SalsifyPushStatus } from "@/lib/shipping/salsify-push";
import type { RealityCheckView } from "@/lib/shipping/blended-view";
import type { UspsFee } from "@/lib/shipping/dims";
import { BlendedCell, BlendedPanel, UspsFeeQuoteNote } from "@/components/shipping/blended-cost";
import { ModeBadge } from "../quotes/quotes-client";
import { InfoTip } from "@/components/ui/info-tip";
import { BLEND_HELP, FORM_HELP, PRODUCTS_HELP as H } from "@/components/shipping/help-text";

type Run = { id: string; mode: string; status: "PENDING" | "RUNNING" | "READY" | "FAILED" | "CANCELLED"; listId: string; total: number; done: number; failed: number; error: string | null; startedBy: string | null; createdAt: string; startedAt: string; finishedAt: string | null };
type Item = ProductPage["items"][number];
type Detail = { partNumber: string; name: string | null; status: string; error: string | null; weight: number | null; dims: { length: number; width: number; height: number } | null; sizeSource: string | null; upsBillable: number | null; uspsBillable: number | null; mode: string; quotedAt: string; rows: RateRow[]; blended: BlendDetail | null; uspsFee?: UspsFee };

/** When UPS billed at a weight other than the standard ÷139 size rule gives (a contract divisor), says so. */
function upsRuleNote(d: Pick<Detail, "weight" | "dims" | "upsBillable">) {
  if (d.weight == null || !d.dims || d.upsBillable == null) return "";
  const standard = billable(d.weight, d.dims).ups;
  return standard !== d.upsBillable ? ` (as UPS billed it; ${standard} lb by the standard ÷139 size rule)` : "";
}

const STATUS: Record<Run["status"], { label: string; variant: "secondary" | "warning" | "success" | "destructive" }> = {
  PENDING: { label: "Starting", variant: "secondary" },
  RUNNING: { label: "Running", variant: "warning" },
  READY: { label: "Ready", variant: "success" },
  FAILED: { label: "Failed", variant: "destructive" },
  CANCELLED: { label: "Cancelled", variant: "secondary" },
};
const FILTER_LABELS = { all: "All products", ok: "Quoted", nodata: "Missing weight/size", failed: "Failed" } as const;
const money = (v: number | null) => (v == null ? "—" : `$${v.toFixed(2)}`);
const lb = (v: number | null) => (v == null ? "—" : `${v} lb`);

function Cheapest({ usps, ups }: { usps: number | null; ups: number | null }) {
  const c = cheaper(usps, ups);
  if (!c) return <span className="text-gray-400">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className="tabular-nums text-gray-900">{money(c === "USPS" ? usps : ups)}</span>
      <CarrierBadge carrier={c} />
    </span>
  );
}

export function ProductsClient(props: {
  mode: string;
  origins: { code: string; name: string; zip: string }[];
  zones: Record<string, number>;
  listId: string;
  canRun: boolean;
  canManageSettings: boolean;
  /** Has "run reports & pull data" (start/stop Products runs, read inventory). */
  mayRun: boolean;
  schedule: { frequency: string; next: string | null; timezone: string; zoneLabel: string } | null;
  runs: Run[];
  selectedId: string | null;
  query: { q: string; filter: keyof typeof FILTER_LABELS };
  page: ProductPage | null;
  inventory: InventoryStatus;
  reality: RealityCheckView | null;
  push: SalsifyPushStatus;
}) {
  const { runs, page } = props;
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState(props.query.q);
  const [detail, setDetail] = useState<{ item: Item; data: Detail | null; error?: string } | null>(null);
  const active = runs.find((r) => r.status === "RUNNING" || r.status === "PENDING");
  const inventoryRunning = ["RUNNING", "PENDING"].includes(props.inventory.last?.status ?? "") || ["RUNNING", "PENDING"].includes(props.push.last?.status ?? "");
  const selected = runs.find((r) => r.id === props.selectedId) ?? null;
  const originName = (code: string) => props.origins.find((o) => o.code === code)?.name ?? code;
  const busiest = props.origins.filter((o) => props.zones[o.code]);

  // live progress
  useEffect(() => {
    if (!active && !inventoryRunning) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [active, inventoryRunning, router]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  const progress = useMemo(() => (active ? pace(active, now) : null), [active, now]);

  const go = (params: Record<string, string | number | null | undefined>) => {
    const next = new URLSearchParams();
    const merged = { run: props.selectedId, q: props.query.q, filter: props.query.filter, page: page?.page ?? 1, ...params };
    for (const [k, v] of Object.entries(merged)) if (v != null && v !== "" && !(k === "filter" && v === "all") && !(k === "page" && Number(v) === 1)) next.set(k, String(v));
    router.push(`/tools/shipping-rates/products${next.size ? `?${next}` : ""}`);
  };

  async function runNow() {
    if (!confirm(`Quote every product on Salsify list ${props.listId}? Each product takes 42 ${props.mode === "live" ? "live" : "simulated"} quotes, so a long list runs for a while.`)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ id: string }>("/api/tools/shipping-rates/products/runs", { method: "POST" });
      router.push(`/tools/shipping-rates/products?run=${r.id}`);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function runInventory() {
    setError(null);
    try {
      await apiFetch("/api/tools/shipping-rates/inventory", { method: "POST" });
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function pushNow() {
    if (!confirm(`Push blended costs to the Salsify property "${props.push.property}"? Only products whose cost or note changed are written.`)) return;
    setError(null);
    try {
      await apiFetch("/api/tools/shipping-rates/salsify-push", { method: "POST" });
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function cancel(id: string) {
    try {
      await apiFetch(`/api/tools/shipping-rates/products/runs/${id}/cancel`, { method: "POST" });
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function open(item: Item) {
    setDetail({ item, data: null });
    try {
      const data = await apiFetch<Detail>(`/api/tools/shipping-rates/products/items/${item.id}`);
      setDetail({ item, data });
    } catch (err) {
      setDetail({ item, data: null, error: (err as Error).message });
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Product shipping rates<InfoTip label="Product shipping rates" className="ml-0">{H.card}</InfoTip> <ModeBadge mode={props.mode} />
          </CardTitle>
          <CardDescription>
            Every product on {props.listId ? <>Salsify list <span className="font-mono">{props.listId}</span></> : "a Salsify list"} quoted with its real shipping weight and box size: USPS Ground Advantage and UPS Ground (business and home) from each warehouse to zones 2–8, one product at a time.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!props.listId && (
            <Alert variant="info">
              No Salsify list is set yet.{" "}
              {props.canManageSettings ? (
                <Link href="/tools/shipping-rates/settings" className="font-medium underline">
                  Set it in Settings → Products
                </Link>
              ) : (
                "Ask whoever manages this tool's settings to set it."
              )}
            </Alert>
          )}
          {active ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-3 text-sm text-gray-700">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                <span>
                  {active.total ? `Quoting ${active.done.toLocaleString()} of ${active.total.toLocaleString()} products` : "Reading the Salsify list…"}
                  {active.failed ? `, ${active.failed} not quoted` : ""}
                  {progress && (
                    <span className="text-gray-500 tabular-nums">
                      {" "}
                      · {duration(progress.ms)} elapsed
                      {progress.perMin != null && <> · {progress.perMin >= 10 ? Math.round(progress.perMin) : progress.perMin.toFixed(1)}/min</>}
                      {progress.etaMs != null && <> · about {duration(progress.etaMs)} left</>}
                    </span>
                  )}
                </span>
                {props.mayRun && (
                  <Button size="sm" variant="outline" onClick={() => cancel(active.id)}>
                    <Square className="h-3.5 w-3.5" /> Cancel
                  </Button>
                )}
              </div>
              <div className="h-2 w-full max-w-md rounded-full bg-gray-100 overflow-hidden">
                <div className="h-full bg-blue-600 transition-all" style={{ width: `${active.total ? (100 * active.done) / active.total : 0}%` }} />
              </div>
            </div>
          ) : props.mayRun ? (
            <div className="flex items-center gap-1">
              <Button onClick={runNow} disabled={busy || !props.canRun}>
                <Play className="h-4 w-4" /> {busy ? "Starting…" : "Run now"}
              </Button>
              <InfoTip label="Run now">{H.runNow}</InfoTip>
            </div>
          ) : null}
          <p className="text-xs text-gray-500">
            {props.schedule ? (
              <>
                Scheduled run: {props.schedule.frequency}
                {props.schedule.next && (
                  <>
                    ; next {new Date(props.schedule.next).toLocaleString("en-US", { timeZone: props.schedule.timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} {props.schedule.zoneLabel}
                  </>
                )}
                {props.mode !== "live" && " (skipped while the tool is in simulated mode)"}.
              </>
            ) : (
              "Scheduled run: off (turn it on in Settings → Products)."
            )}
            <InfoTip label="Scheduled run">{H.schedule}</InfoTip>
          </p>
          {error && <Alert variant="error">{error}</Alert>}
        </CardContent>
      </Card>

      {runs.length > 0 && selected && (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-end gap-4">
              <div className="w-80">
                <Label>
                  Run<InfoTip label="Run">{H.run}</InfoTip>
                </Label>
                <Select value={selected.id} onValueChange={(v) => go({ run: v, page: 1 })}>
                  <SelectTrigger className="[&>span]:truncate [&>span]:text-left">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {runs.map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {formatDateTime(r.createdAt)} · {r.done.toLocaleString()} products · {STATUS[r.status].label.toLowerCase()}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm text-gray-600 pb-2">
                <Badge variant={STATUS[selected.status].variant}>{STATUS[selected.status].label}</Badge>
                <InfoTip label="run status" className="ml-0">{H.status}</InfoTip>
                <ModeBadge mode={selected.mode} />
                <span className="tabular-nums">{duration(elapsedMs(selected, now))}</span>
                {selected.startedBy && <span className="text-xs text-gray-500">by {selected.startedBy}</span>}
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <a href={`/api/tools/shipping-rates/products/runs/${selected.id}/export?blended=1`}>
                  <Button size="sm" variant="outline" type="button">
                    <Download className="h-4 w-4" /> Blended costs CSV
                  </Button>
                </a>
                <InfoTip label="Blended costs CSV" className="ml-0">{H.blendedCsv}</InfoTip>
                <a href={`/api/tools/shipping-rates/products/runs/${selected.id}/export`}>
                  <Button size="sm" variant="outline" type="button">
                    <Download className="h-4 w-4" /> All quotes CSV
                  </Button>
                </a>
                <InfoTip label="All quotes CSV" className="ml-0">{H.quotesCsv}</InfoTip>
              </div>
            </div>
            {selected.error && <Alert variant="error" className="mt-2">{selected.error}</Alert>}
          </CardHeader>
          <CardContent className="space-y-4">
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                go({ q, page: 1 });
              }}
            >
              <div className="w-72">
                <Label htmlFor="prod-q">
                  Search<InfoTip label="Search">{H.search}</InfoTip>
                </Label>
                <Input id="prod-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Part number or name" />
              </div>
              <Button type="submit" variant="outline">
                <Search className="h-4 w-4" /> Search
              </Button>
              <div className="w-56">
                <Label>
                  Show<InfoTip label="Show">{H.show}</InfoTip>
                </Label>
                <Select value={props.query.filter} onValueChange={(v) => go({ filter: v, page: 1 })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(FILTER_LABELS) as (keyof typeof FILTER_LABELS)[]).map((f) => {
                      const c = page?.counts;
                      const n = !c ? null : f === "all" ? (c.OK ?? 0) + (c.NO_DATA ?? 0) + (c.FAILED ?? 0) : f === "ok" ? c.OK ?? 0 : f === "nodata" ? c.NO_DATA ?? 0 : c.FAILED ?? 0;
                      return (
                        <SelectItem key={f} value={f}>
                          {FILTER_LABELS[f]}
                          {n != null ? ` (${n.toLocaleString()})` : ""}
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>
            </form>

            <TableWrap>
              <thead>
                <tr>
                  <Th rowSpan={2}>
                    Part #<InfoTip label="Part #">{H.part}</InfoTip>
                  </Th>
                  <Th rowSpan={2}>
                    Name<InfoTip label="Name">{H.name}</InfoTip>
                  </Th>
                  <Th rowSpan={2}>
                    Weight · box (in)<InfoTip label="Weight · box">{H.weightBox}</InfoTip>
                  </Th>
                  <Th rowSpan={2} className="text-right">
                    Billable lb<InfoTip label="Billable lb">{FORM_HELP.billable}</InfoTip>
                    <span className="block normal-case font-normal">UPS / USPS</span>
                  </Th>
                  <Th rowSpan={2} className="border-l border-gray-200">
                    Blended cost<InfoTip label="Blended cost">{H.blended}</InfoTip>
                    <span className="block normal-case font-normal">per unit</span>
                  </Th>
                  {busiest.map((o) => (
                    <Th key={o.code} colSpan={2} className="text-center border-l border-gray-200">
                      {o.name} · zone {props.zones[o.code]}
                      <InfoTip label={`${o.name} · zone ${props.zones[o.code]}`}>{H.busiest}</InfoTip>
                    </Th>
                  ))}
                </tr>
                <tr>
                  {busiest.map((o) => (
                    <HomeBusinessHeads key={o.code} />
                  ))}
                </tr>
              </thead>
              <tbody>
                {!page || page.items.length === 0 ? (
                  <EmptyRow colSpan={5 + busiest.length * 2}>{active && selected.id === active.id ? "Products appear here as they're quoted." : "No products match."}</EmptyRow>
                ) : (
                  page.items.map((i) => (
                    <Tr key={i.id} className="cursor-pointer hover:bg-gray-50" onClick={() => i.status === "OK" && open(i)}>
                      <Td className="font-medium whitespace-nowrap">{i.partNumber}</Td>
                      <Td className="max-w-48 truncate" title={i.name ?? undefined}>
                        {i.name ?? <span className="text-gray-400">—</span>}
                      </Td>
                      <Td className="whitespace-nowrap tabular-nums">
                        {i.weight != null ? lb(i.weight) : <span className="text-gray-400">—</span>}
                        {i.length != null && <span className="text-gray-500"> · {`${i.length}×${i.width}×${i.height}`}</span>}
                        {i.sizeSource === "fallback" && (
                          <Badge variant="warning" className="ml-1.5">
                            UPC
                          </Badge>
                        )}
                        {i.sizeSource === "mixed" && (
                          <Badge variant="warning" className="ml-1.5">
                            Part UPC
                          </Badge>
                        )}
                      </Td>
                      <Td className="text-right tabular-nums whitespace-nowrap">{i.upsBillable != null ? `${i.upsBillable} / ${i.uspsBillable}` : "—"}</Td>
                      {i.status === "OK" && (
                        <Td className="border-l border-gray-100">
                          <BlendedCell b={i.blended} origins={props.origins} />
                        </Td>
                      )}
                      {i.status === "OK" ? (
                        busiest.map((o) => (
                          <BusiestCells key={o.code} b={i.busiest[o.code]} />
                        ))
                      ) : (
                        <Td colSpan={1 + busiest.length * 2} className={cn("text-sm border-l border-gray-100", i.status === "FAILED" ? "text-red-700" : "text-amber-700")}>
                          {i.error ?? (i.status === "NO_DATA" ? "Missing weight or size in Salsify" : "Couldn't be quoted")}
                        </Td>
                      )}
                    </Tr>
                  ))
                )}
              </tbody>
            </TableWrap>

            {page && (
              <div className="flex items-center justify-between text-sm text-gray-600">
                <span>
                  {page.total.toLocaleString()} product{page.total === 1 ? "" : "s"} · page {page.page} of {page.pages}. Click a product for every zone.
                </span>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={page.page <= 1} onClick={() => go({ page: page.page - 1 })}>
                    <ChevronLeft className="h-4 w-4" /> Previous
                  </Button>
                  <Button size="sm" variant="outline" disabled={page.page >= page.pages} onClick={() => go({ page: page.page + 1 })}>
                    Next <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}
            <p className="text-xs text-gray-500">
              <strong>Blended cost</strong> is the expected shipping cost per unit: each warehouse&apos;s share of this product&apos;s orders (from its own recent shipments, else where it&apos;s stocked, from Mango) × that warehouse&apos;s usual zone mix × the carrier mix (Settings). Hover for the range; click a product for the details.
            </p>
            {busiest.length > 0 && <p className="text-xs text-gray-500">The summary columns show each warehouse&apos;s most-used zone (from the latest cost report): the cheapest price for a home address (USPS vs UPS residential) and for a business address (USPS vs UPS commercial).</p>}
          </CardContent>
        </Card>
      )}

      <InventoryCard status={props.inventory} canRun={props.mayRun} onRun={runInventory} />
      <PushCard status={props.push} canRun={props.canManageSettings} onRun={pushNow} />
      {props.reality && <RealityCheckCard r={props.reality} />}

      <Dialog open={!!detail} onOpenChange={(o) => !o && setDetail(null)}>
        <DialogContent className="w-[96vw] max-w-[1800px] max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto overflow-x-hidden">
          <DialogHeader>
            <div className="flex flex-wrap items-start justify-between gap-3 pr-8">
              <DialogTitle>
                {detail?.item.partNumber}
                {detail?.item.name ? ` · ${detail.item.name}` : ""}
              </DialogTitle>
              {detail?.data?.blended?.cost != null && (
                <div className="flex items-center gap-1">
                  <Button asChild variant="outline" size="sm">
                    <a href={`/api/tools/shipping-rates/products/items/${detail.item.id}/workbook`} download>
                      <Download className="h-4 w-4" /> Calculation workbook
                    </a>
                  </Button>
                  <InfoTip label="Calculation workbook" className="ml-0">{H.workbook}</InfoTip>
                </div>
              )}
            </div>
            <DialogDescription>
              {detail?.data
                ? `${lb(detail.data.weight)}${detail.data.dims ? `, ${detail.data.dims.length} × ${detail.data.dims.width} × ${detail.data.dims.height} in` : ""}${detail.data.sizeSource === "fallback" ? " (UPC values)" : ""}. Billable: UPS ${detail.data.upsBillable} lb${upsRuleNote(detail.data)}, USPS ${detail.data.uspsBillable} lb. Quoted ${formatDateTime(detail.data.quotedAt)}.`
                : "Loading…"}
              {detail?.data && <InfoTip label="weight, box and billable weight">{H.detail}</InfoTip>}
            </DialogDescription>
          </DialogHeader>
          {detail?.error && <Alert variant="error">{detail.error}</Alert>}
          {detail?.data && (
            <div className="space-y-6">
              {detail.data.blended && (
                <div className="rounded-lg border border-gray-200 p-4">
                  <BlendedPanel b={detail.data.blended} origins={props.origins} />
                </div>
              )}
              <UspsFeeQuoteNote fee={detail.data.uspsFee} />
              <ProductRatesTable rows={detail.data.rows} originName={originName} />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Second header row: Home / Business under each warehouse. */
function HomeBusinessHeads() {
  return (
    <>
      <Th className="text-right border-l border-gray-200">
        Home<InfoTip label="Home">{H.home}</InfoTip>
      </Th>
      <Th className="text-right">
        Business<InfoTip label="Business">{H.business}</InfoTip>
      </Th>
    </>
  );
}

function BusiestCells({ b }: { b?: { usps: number | null; com: number | null; res: number | null } }) {
  return (
    <>
      <Td className="text-right border-l border-gray-100">
        <Cheapest usps={b?.usps ?? null} ups={b?.res ?? null} />
      </Td>
      <Td className="text-right">
        <Cheapest usps={b?.usps ?? null} ups={b?.com ?? null} />
      </Td>
    </>
  );
}

/** Mango inventory: when it was last read, progress, and items that couldn't be read. */
function InventoryCard({ status, canRun, onRun }: { status: InventoryStatus; canRun: boolean; onRun: () => void }) {
  const last = status.last;
  const running = last?.status === "RUNNING" || last?.status === "PENDING";
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          Mango inventory<InfoTip label="Mango inventory">{H.inventory}</InfoTip>
        </CardTitle>
        <CardDescription>Stock per warehouse and recent shipments for each product, read from Mango&apos;s inventory page. A product&apos;s shipments come mainly from the cost report&apos;s orders; this page adds the newest ones, and its stock helps split orders between Las Vegas and Groveport.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-3 text-sm text-gray-700">
          {last ? (
            <>
              <Badge variant={STATUS[last.status].variant}>{STATUS[last.status].label}</Badge>
              <span>
                {running ? `Reading ${last.done.toLocaleString()} of ${last.total.toLocaleString()} items…` : `Last read ${formatDateTime(last.finishedAt ?? last.createdAt)}: ${last.done.toLocaleString()} items`}
                {last.failed > 0 && <span className="text-red-700"> · {last.failed.toLocaleString()} couldn&apos;t be read</span>}
              </span>
              {last.startedBy && <span className="text-xs text-gray-500">by {last.startedBy}</span>}
            </>
          ) : (
            <span>Not read yet. Until it is, every product uses the company-wide warehouse split.</span>
          )}
          {canRun && (
            <Button size="sm" variant="outline" className="ml-auto" onClick={onRun} disabled={running}>
              {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} {running ? "Reading…" : "Read inventory now"}
            </Button>
          )}
          {canRun && (
            <InfoTip label="Read inventory now" className="ml-0">{H.readNow}</InfoTip>
          )}
        </div>
        {last?.error && <Alert variant="error">{last.error}</Alert>}
        {status.errorSamples.length > 0 && (
          <details className="text-sm text-gray-600">
            <summary className="cursor-pointer">
              {status.withErrors.toLocaleString()} item{status.withErrors === 1 ? "" : "s"} with a read problem (they keep their last good figures)
              <InfoTip label="read problems">{H.readErrors}</InfoTip>
            </summary>
            <ul className="mt-2 space-y-1">
              {status.errorSamples.map((e) => (
                <li key={e.partNumber}>
                  <span className="font-mono">{e.partNumber}</span>: {e.error}
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}

/** Checks the blended method against what we actually paid, by weight band, at both carrier choices. */
function RealityCheckCard({ r }: { r: RealityCheckView }) {
  const day = (iso: string | null) => (iso ? formatDateTime(iso).split(",")[0] : "?");
  const pct = (p: number | null, shipments: number) =>
    p == null ? <span className="text-gray-400">{shipments ? "too few" : "—"}</span> : <span className={cn(Math.abs(p) > 10 ? "font-medium text-amber-700" : "text-gray-500")}>{p > 0 ? "+" : ""}{p}%</span>;
  const used = (m: RealityCheckView["method"]) =>
    r.method === m ? (
      <>
        <Badge className="ml-1">used</Badge>
        <InfoTip label="used">{H.used}</InfoTip>
      </>
    ) : null;
  const days = r.reportFrom && r.reportTo ? Math.max(1, Math.round((Date.parse(r.reportTo) - Date.parse(r.reportFrom)) / 86_400_000) + 1) : null;
  const perMonth = days ? Math.round((r.carrierChoice / days) * 30) : null;
  const name = (code: string) => r.origins.find((o) => o.code === code)?.name ?? code;
  const uplift = Object.entries(r.upsUplift).filter(([, v]) => v > 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span>
            Reality check: blended method vs what we paid
            <InfoTip label="Reality check">{H.reality}</InfoTip>
          </span>
          {r.overallPct != null && (
            <span className="inline-flex items-center">
              <Badge variant={r.reliable ? "success" : "warning"}>{r.reliable ? `Within ${r.overallPct}% on average` : `Off by ${r.overallPct}% on average`}</Badge>
              <InfoTip label="the average difference">{H.verdict}</InfoTip>
            </span>
          )}
        </CardTitle>
        <CardDescription>
          For the shipments in the cost report ({day(r.reportFrom)} – {day(r.reportTo)}), the blended method&apos;s cost from the rate chart ({r.runMode === "live" ? "live" : "simulated"} quote run of {day(r.runAt)}) compared with the average we actually paid per package, at our actual carrier mix and if everything went on the cheapest carrier. This checks the method, not each product. The badge, the blended costs and the Salsify push use the column marked &quot;used&quot; (Settings → Blended cost method).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {r.runMode !== "live" && <Alert variant="warning">The newest quote run uses simulated prices, so this comparison is only a demonstration.</Alert>}
        {r.surcharge === "no-data" && (
          <Alert variant="warning">UPS surcharges are turned on, but the newest cost report was processed before the portal kept its surcharge breakdown, so none are added yet. The next Mango cost import (or a fresh upload on the Cost reports tab) adds them.</Alert>
        )}
        <TableWrap>
          <thead>
            <tr>
              <Th>
                Billed weight<InfoTip label="Billed weight">{H.band}</InfoTip>
              </Th>
              <Th className="text-right">
                Shipments<InfoTip label="Shipments">{H.bandShipments}</InfoTip>
              </Th>
              <Th className="text-right">
                Paid (avg)<InfoTip label="Paid (avg)">{H.paid}</InfoTip>
              </Th>
              <Th className="text-right">
                At our carrier mix<InfoTip label="At our carrier mix">{H.atMix}</InfoTip>
                {used("actual-mix")}
              </Th>
              <Th className="text-right">
                If cheapest carrier<InfoTip label="If cheapest carrier">{H.ifCheapest}</InfoTip>
                {used("cheapest")}
              </Th>
              <Th className="text-right">
                Carrier choice cost<InfoTip label="Carrier choice cost">{H.carrierChoice}</InfoTip>
              </Th>
            </tr>
          </thead>
          <tbody>
            {r.bands.map((b) => (
              <Tr key={b.label}>
                <Td>{b.label}</Td>
                <Td className="text-right tabular-nums">{b.shipments.toLocaleString()}</Td>
                <Td className="text-right tabular-nums">{money(b.actual)}</Td>
                <Td className="text-right tabular-nums">
                  {money(b.actualMix)} <span className="ml-1 text-xs">{pct(b.actualMixPct, b.shipments)}</span>
                </Td>
                <Td className="text-right tabular-nums">
                  {money(b.cheapest)} <span className="ml-1 text-xs">{pct(b.cheapestPct, b.shipments)}</span>
                </Td>
                <Td className="text-right tabular-nums">{b.carrierChoice ? `$${b.carrierChoice.toLocaleString()}` : <span className="text-gray-400">—</span>}</Td>
              </Tr>
            ))}
            <Tr className="bg-gray-50 font-medium">
              <Td colSpan={3}>
                Average difference from what we paid<InfoTip label="Average difference">{H.avgRow}</InfoTip>
              </Td>
              <Td className="text-right tabular-nums">{r.actualMixPct == null ? "—" : `${r.actualMixPct}%`}</Td>
              <Td className="text-right tabular-nums">{r.cheapestPct == null ? "—" : `${r.cheapestPct}%`}</Td>
              <Td className="text-right tabular-nums">${r.carrierChoice.toLocaleString()}</Td>
            </Tr>
          </tbody>
        </TableWrap>
        <p className="text-sm text-gray-700">
          {r.overallPct == null
            ? "Not enough shipments in the cost report to judge yet."
            : r.reliable
              ? "The method looks reliable: across weights, it lands within 10% of what we paid on average."
              : r.method === "cheapest"
                ? "The cheapest-carrier method is more than 10% off on average. Our actual carrier mix is usually closer to what we paid (Settings → Blended cost method)."
                : "The method is more than 10% off on average. Check the UPS surcharges below and the bands that are off."}
        </p>
        <p className="text-sm text-gray-700">
          <span className="font-medium">
            Carrier choice<InfoTip label="Carrier choice">{H.carrierChoice}</InfoTip>:
          </span> shipping at our actual mix rather than always on the cheapest carrier cost about ${r.carrierChoice.toLocaleString()} over these {days ?? "?"} days
          {perMonth != null && <> (about ${perMonth.toLocaleString()} a month)</>}, at quoted prices. Some of it can&apos;t be avoided: retailer routing guides that require UPS, and packages too large for USPS.{" "}
          <Link href="/tools/shipping-rates/carrier-choice" className="font-medium text-blue-600 hover:underline">
            See the packages and their orders
          </Link>
        </p>
        <p className="text-xs text-gray-500">
          UPS surcharges<InfoTip label="UPS surcharges" className="ml-0.5">{BLEND_HELP.surcharges}</InfoTip>:{" "}
          {r.surcharge === "off"
            ? "off (UPS is priced at the quote)."
            : r.surcharge === "no-data"
              ? "on, waiting for a newer cost report."
              : uplift.length
                ? `on, added to UPS quotes from the cost report: ${uplift
                    .map(([o, v]) => `${name(o)} +${Math.round(v * 1000) / 10}% overall (${(r.upsUpliftByBand[o] ?? []).map((x, i) => `${r.bands[i]?.label ?? ""} +${Math.round(x * 100)}%`).join(", ")})`)
                    .join("; ")}.`
                : "on, but the cost report shows none beyond what the quotes include."}
        </p>
        {r.expedited.packages > 0 && (
          <p className="text-xs text-gray-500">
            {r.expedited.method === "net"
              ? `Both columns are net of the $${Math.round(r.expedited.customerPaid).toLocaleString()} customers paid to expedite ${r.expedited.packages.toLocaleString()} packages.`
              : r.expedited.method === "full"
                ? `${r.expedited.packages.toLocaleString()} packages the customer paid to expedite count at full cost in both columns.`
                : `${r.expedited.packages.toLocaleString()} packages the customer paid to expedite are left out of both columns, as the carrier mix leaves them out.`}
          </p>
        )}
        {r.filter && (
          <p className="text-xs text-gray-500">
            {r.filter.applied
              ? `Channel filter on: counting only ${r.filter.include.join(", ")} (${r.filter.kept.toLocaleString()} of ${r.filter.total.toLocaleString()} packages)${r.filter.chargesFiltered ? "" : "; the UPS surcharges still use every package until the cost report is imported again"}.`
              : r.filter.reason === "reimport"
                ? "Channel filter on, but not applied: the cost report was imported before USPS labels got their channel (Customer_Number). Import it again; until then every package counts."
                : r.filter.reason === "no-match"
                ? "Channel filter on, but none of the ticked channels is in the cost report: every package counts. Check the channels in Settings."
                : "Channel filter on, but not applied yet: import the cost report again so its packages are kept one by one."}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** Blended cost → Salsify: the last push and "Push now". */
function PushCard({ status, canRun, onRun }: { status: SalsifyPushStatus; canRun: boolean; onRun: () => void }) {
  const last = status.last;
  const running = last?.status === "RUNNING" || last?.status === "PENDING";
  const n = (v: number) => v.toLocaleString();
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          Salsify push<InfoTip label="Salsify push">{H.push}</InfoTip>
        </CardTitle>
        <CardDescription>
          {status.property ? (
            <>
              Writes each product&apos;s blended cost to the Salsify property <span className="font-mono">{status.property}</span> as four values: cost, note, cheapest carrier, date pushed. {status.enabled ? "Runs on the schedule in Settings." : "Automatic push is off (Settings)."}
            </>
          ) : (
            "Not set up: choose the Salsify property in Settings → Push blended cost to Salsify."
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-3 text-sm text-gray-700">
          {last ? (
            <>
              <Badge variant={STATUS[last.status].variant}>{STATUS[last.status].label}</Badge>
              <span>
                {running ? `Pushing: ${n(last.done)} of ${n(last.products)} products checked` : `Last push ${formatDateTime(last.finishedAt ?? last.createdAt)}`}
                {" · "}
                {n(last.written)} written · {n(last.unchanged)} unchanged · {n(last.skipped)} skipped
                {last.failed > 0 && <span className="text-red-700"> · {n(last.failed)} failed</span>}
                <InfoTip label="push counts">{H.pushCounts}</InfoTip>
              </span>
              {last.startedBy && <span className="text-xs text-gray-500">by {last.startedBy}</span>}
            </>
          ) : (
            <span>Nothing pushed yet.</span>
          )}
          {canRun && status.property && (
            <Button size="sm" variant="outline" className="ml-auto" onClick={onRun} disabled={running}>
              {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} {running ? "Pushing…" : "Push now"}
            </Button>
          )}
          {canRun && status.property && <InfoTip label="Push now" className="ml-0">{H.pushNow}</InfoTip>}
        </div>
        {last?.error && <Alert variant="error">{last.error}</Alert>}
        {last && last.problems.length > 0 && (
          <details className="text-sm text-gray-600">
            <summary className="cursor-pointer">
              {n(last.skipped + last.failed)} product{last.skipped + last.failed === 1 ? "" : "s"} not written (skipped or failed)
              <InfoTip label="products not written">{H.pushProblems}</InfoTip>
            </summary>
            <ul className="mt-2 space-y-1">
              {last.problems.map((p) => (
                <li key={p.partNumber}>
                  <span className="font-mono">{p.partNumber}</span>: {p.reason}
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
