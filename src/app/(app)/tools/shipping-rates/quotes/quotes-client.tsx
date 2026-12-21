"use client";

import { InfoTip } from "@/components/ui/info-tip";
import { QUOTES_HELP as H } from "@/components/shipping/help-text";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Download, Loader2, Play, RotateCcw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableWrap, Th, Td, Tr, EmptyRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { cn, formatDateTime } from "@/lib/utils";
import type { QuoteCell } from "@/lib/shipping/analysis";
import { weightLabel, ZONES } from "@/lib/shipping/weights";
import { duration, elapsedMs } from "@/lib/format-duration";

type Run = { id: string; mode: string; status: "PENDING" | "RUNNING" | "READY" | "FAILED" | "CANCELLED"; total: number; done: number; failed: number; error: string | null; startedBy: string | null; createdAt: string; startedAt: string; startDone: number; finishedAt: string | null };

const SERVICES = [
  { key: "GROUND_ADVANTAGE", label: "USPS Ground Advantage" },
  { key: "GROUND_COM", label: "UPS Ground — commercial" },
  { key: "GROUND_RES", label: "UPS Ground — residential" },
  { key: "GROUND_ADVANTAGE_UZ", label: "USPS by USPS zone" },
];

export function ModeBadge({ mode }: { mode: string }) {
  return mode === "live" ? <Badge variant="success">Live carrier rates</Badge> : <Badge variant="warning">Simulated rates (not real prices)</Badge>;
}

export function QuotesClient({ mode, schedule, gridSize, origins, runs, selectedId, quotes, canRun }: { mode: string; schedule: { next: string | null; timezone: string; zoneLabel: string; frequency: "daily" | "weekly" } | null; gridSize: number; origins: { code: string; name: string; zip: string }[]; runs: Run[]; selectedId: string | null; canRun: boolean; quotes: QuoteCell[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [origin, setOrigin] = useState(origins[0]?.code ?? "");
  const [service, setService] = useState("GROUND_ADVANTAGE");
  const active = runs.find((r) => r.status === "RUNNING" || r.status === "PENDING");
  const selected = runs.find((r) => r.id === selectedId);

  // "View": show that run's rates (below the runs list) and scroll down to them, so the click is visible.
  const ratesRef = useRef<HTMLDivElement>(null);
  const pendingScroll = useRef(false);
  const [scrollTick, setScrollTick] = useState(0);
  const [loadingRun, startLoadingRun] = useTransition();
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const view = (r: Run) => {
    pendingScroll.current = true;
    if (r.id === selectedId) return setScrollTick((t) => t + 1); // already shown: just go to it
    setLoadingId(r.id);
    startLoadingRun(() => router.push(`/tools/shipping-rates/quotes?run=${r.id}`, { scroll: false }));
  };
  useEffect(() => {
    if (!pendingScroll.current || !ratesRef.current) return;
    pendingScroll.current = false;
    ratesRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [selectedId, scrollTick]);

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(t);
  }, [active, router]);

  // ticking clock for the running timer
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  const pace = useMemo(() => {
    if (!active) return null;
    const ms = elapsedMs(active, now);
    const doneThisPass = active.done - active.startDone;
    const perMin = ms > 5000 && doneThisPass > 0 ? doneThisPass / (ms / 60000) : null;
    const left = active.total - active.done;
    return { ms, perMin, etaMs: perMin ? (left / perMin) * 60000 : null };
  }, [active, now]);

  async function retry(r: Run) {
    if (!confirm(`Re-quote the ${r.failed.toLocaleString()} failed quotes in this run? Quotes that already have a price are kept.`)) return;
    setError(null);
    try {
      await apiFetch(`/api/tools/shipping-rates/runs/${r.id}/retry`, { method: "POST" });
      router.push(`/tools/shipping-rates/quotes?run=${r.id}`);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function start() {
    const what = mode === "live" ? `This makes ${gridSize.toLocaleString()} live requests to UPS and Endicia and can take a while.` : `This creates ${gridSize.toLocaleString()} simulated quotes (not real prices).`;
    if (!confirm(`${what} Start the quote run?`)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ id: string }>("/api/tools/shipping-rates/runs", { method: "POST" });
      router.push(`/tools/shipping-rates/quotes?run=${r.id}`);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string) {
    try {
      await apiFetch(`/api/tools/shipping-rates/runs/${id}/cancel`, { method: "POST" });
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // weight × zone grid for the chosen origin and service
  const grid = useMemo(() => {
    const cells = quotes.filter((q) => q.origin === origin && q.service === service);
    const weights = [...new Set(cells.map((q) => q.weight))].sort((a, b) => a - b);
    const at = new Map(cells.map((q) => [`${q.weight}|${q.zone}`, q]));
    return { weights, at };
  }, [quotes, origin, service]);
  // failure reasons, most common first (account numbers etc. kept; long messages trimmed)
  const errorSummary = useMemo(() => {
    const m = new Map<string, number>();
    for (const q of quotes) if (q.error) m.set(q.error.slice(0, 220), (m.get(q.error.slice(0, 220)) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  }, [quotes]);
  // UPS returns the list rate as both values when no negotiated rate is available
  const upsPriced = selected?.mode === "live" ? quotes.filter((q) => q.carrier === "UPS" && q.amount != null).length : 0;
  const listOnlyUps = selected?.mode === "live" ? quotes.filter((q) => q.carrier === "UPS" && q.amount != null && q.listAmount != null && q.amount === q.listAmount).length : 0;
  const zips = useMemo(() => Object.fromEntries(ZONES.map((z) => [z, quotes.find((q) => q.origin === origin && q.zone === z)?.destZip ?? ""])), [quotes, origin]);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>
              Run a quote<InfoTip label="Run a quote">{H.card}</InfoTip>
            </CardTitle>
            <ModeBadge mode={mode} />
          </div>
          <CardDescription>
            Pulls a rate for every warehouse, zone 2–8 and weight: USPS Ground Advantage up to 20 lb (including the 4, 8, 12 and 15.99 oz tiers) and UPS Ground up to 150 lb, both commercial and residential. That&apos;s {gridSize.toLocaleString()} quotes with the current settings.
            {mode !== "live" && " Settings are in simulated mode until UPS and Endicia credentials are added, so prices are placeholders."}
          </CardDescription>
          <p className="text-xs text-gray-500 pt-1">
            {schedule ? (
              <>
                Scheduled run: {schedule.frequency}
                {schedule.next && (
                  <>
                    ; next {new Date(schedule.next).toLocaleString("en-US", { timeZone: schedule.timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} {schedule.zoneLabel}
                  </>
                )}
                {mode !== "live" && " (skipped while the tool is in simulated mode)"}.
              </>
            ) : (
              "Scheduled run: off (turn it on in Settings)."
            )}
            <InfoTip label="Scheduled run">{H.schedule}</InfoTip>
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          {active ? (
            <div className="space-y-2">
              <div className="flex items-center gap-3 text-sm text-gray-700">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                Running: {active.done.toLocaleString()} of {active.total.toLocaleString()} quotes{active.failed ? `, ${active.failed} failed` : ""}
                {pace && (
                  <span className="text-gray-500 tabular-nums">
                    {" "}
                    · {duration(pace.ms)} elapsed
                    {pace.perMin != null && <> · {Math.round(pace.perMin).toLocaleString()}/min</>}
                    {pace.etaMs != null && <> · about {duration(pace.etaMs)} left</>}
                  </span>
                )}
                {canRun && (
                  <Button size="sm" variant="outline" onClick={() => cancel(active.id)}>
                    <Square className="h-3.5 w-3.5" /> Cancel
                  </Button>
                )}
              </div>
              <div className="h-2 rounded-full bg-gray-100 overflow-hidden max-w-xl">
                <div className="h-full bg-blue-600 transition-all" style={{ width: `${active.total ? (100 * active.done) / active.total : 0}%` }} />
              </div>
            </div>
          ) : canRun ? (
            <div className="flex items-center gap-1">
              <Button onClick={start} disabled={busy}>
                <Play className="h-4 w-4" /> {busy ? "Starting…" : "Run quotes now"}
              </Button>
              <InfoTip label="Run quotes now" className="ml-0">{H.runNow}</InfoTip>
            </div>
          ) : (
            <p className="text-sm text-gray-500">Running quotes needs the &quot;run reports &amp; pull data&quot; permission.</p>
          )}
          {error && <Alert>{error}</Alert>}
        </CardContent>
      </Card>

      <TableWrap>
        <thead>
          <tr>
            <Th>
              Run<InfoTip label="Run">{H.run}</InfoTip>
            </Th>
            <Th>
              Rates<InfoTip label="Rates">{H.rates}</InfoTip>
            </Th>
            <Th>
              Quotes<InfoTip label="Quotes">{H.quotes}</InfoTip>
            </Th>
            <Th>
              Status<InfoTip label="Status">{H.status}</InfoTip>
            </Th>
            <Th>
              Time<InfoTip label="Time">{H.time}</InfoTip>
            </Th>
            <Th>
              Started by<InfoTip label="Started by">{H.startedBy}</InfoTip>
            </Th>
            <Th className="text-right">
              <InfoTip label="the run actions">{H.actions}</InfoTip>
            </Th>
          </tr>
        </thead>
        <tbody>
          {runs.length === 0 && <EmptyRow colSpan={7}>No quote runs yet.</EmptyRow>}
          {runs.map((r) => (
            <Tr key={r.id} className={cn(r.id === selectedId && "bg-blue-50/50")}>
              <Td className="whitespace-nowrap">{formatDateTime(r.createdAt)}</Td>
              <Td>
                <ModeBadge mode={r.mode} />
              </Td>
              <Td>
                {r.done.toLocaleString()} / {r.total.toLocaleString()}
                {r.failed > 0 && <span className="text-red-700"> · {r.failed} failed</span>}
              </Td>
              <Td>
                <Badge variant={r.status === "READY" ? "success" : r.status === "FAILED" ? "destructive" : r.status === "RUNNING" ? "warning" : "secondary"}>{r.status.charAt(0) + r.status.slice(1).toLowerCase()}</Badge>
                {r.error && <p className="text-xs text-red-700 mt-1">{r.error}</p>}
              </Td>
              <Td className="whitespace-nowrap tabular-nums text-gray-700">{duration(elapsedMs(r, now))}</Td>
              <Td className="text-gray-500 text-xs">{r.startedBy}</Td>
              <Td className="text-right whitespace-nowrap">
                {canRun && r.failed > 0 && !active && r.mode === mode && (
                  <Button size="sm" variant="ghost" onClick={() => retry(r)} title="Re-quote only the failed quotes">
                    <RotateCcw className="h-3.5 w-3.5" /> Retry failed
                  </Button>
                )}
                <Button
                  size="sm"
                  variant={r.id === selectedId ? "secondary" : "ghost"}
                  onClick={() => view(r)}
                  disabled={loadingRun && loadingId === r.id}
                  title={r.id === selectedId ? "These rates are shown below" : "Show this run's rates"}
                >
                  {loadingRun && loadingId === r.id ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
                    </>
                  ) : r.id === selectedId ? (
                    "Viewing"
                  ) : (
                    "View"
                  )}
                </Button>
                <a href={`/api/tools/shipping-rates/runs/${r.id}/export`} className="inline-flex p-1.5 rounded-md text-gray-400 hover:bg-gray-100 hover:text-gray-700" title="Export CSV">
                  <Download className="h-4 w-4" />
                </a>
              </Td>
            </Tr>
          ))}
        </tbody>
      </TableWrap>

      <div ref={ratesRef} className="scroll-mt-4">
      {selected && quotes.length === 0 && (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>Rates · {formatDateTime(selected.createdAt)}</CardTitle>
              <ModeBadge mode={selected.mode} />
            </div>
            <CardDescription>
              {selected.status === "RUNNING" || selected.status === "PENDING"
                ? "Quotes appear here as the run progresses."
                : `This run has no saved quotes${selected.error ? `: ${selected.error}` : "."}`}
            </CardDescription>
          </CardHeader>
        </Card>
      )}
      {selected && quotes.length > 0 && (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>Rates · {formatDateTime(selected.createdAt)}</CardTitle>
              <ModeBadge mode={selected.mode} />
            </div>
            <CardDescription>
              Price per shipment by weight (rows) and zone (columns). Each zone is quoted to the destination ZIP shown under it.
              <InfoTip label="the rates grid">{H.grid}</InfoTip>
            </CardDescription>
            {errorSummary.length > 0 && (
              <Alert variant="error" className="mt-2">
                <p className="font-medium">Why quotes failed in this run</p>
                <ul className="mt-1 space-y-0.5">
                  {errorSummary.map(([msg, n]) => (
                    <li key={msg}>
                      <span className="font-medium">{n.toLocaleString("en-US")}×</span> {msg}
                    </li>
                  ))}
                </ul>
              </Alert>
            )}
            {listOnlyUps > 0 && (
              <Alert variant="warning" className="mt-2">
                {listOnlyUps.toLocaleString("en-US")} of {upsPriced.toLocaleString("en-US")} UPS prices in this run are list rates: UPS returned no negotiated (account) rate for them. Check that the UPS accounts in Settings are linked to your UPS developer app and have negotiated rates enabled for API use.
              </Alert>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-4">
              <div className="w-56">
                <Label>
                  Warehouse<InfoTip label="Warehouse">{H.warehouse}</InfoTip>
                </Label>
                <Select value={origin} onValueChange={setOrigin}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {origins.map((o) => (
                      <SelectItem key={o.code} value={o.code}>
                        {o.name} ({o.zip})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="w-64">
                <Label>
                  Service<InfoTip label="Service">{H.service}</InfoTip>
                </Label>
                <Select value={service} onValueChange={setService}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SERVICES.map((s) => (
                      <SelectItem key={s.key} value={s.key}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="max-h-[32rem] overflow-y-auto rounded-lg border border-gray-200">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-gray-50">
                  <tr>
                    <Th>
                      Weight<InfoTip label="Weight">{H.weight}</InfoTip>
                    </Th>
                    {ZONES.map((z) => (
                      <Th key={z} className="text-right">
                        Zone {z}
                        <InfoTip label={`Zone ${z}`}>{H.zone}</InfoTip>
                        <span className="block font-normal normal-case tracking-normal text-gray-400">{zips[z]}</span>
                      </Th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {grid.weights.map((w) => (
                    <Tr key={w}>
                      <Td className="font-medium whitespace-nowrap">{weightLabel(w)}</Td>
                      {ZONES.map((z) => {
                        const q = grid.at.get(`${w}|${z}`);
                        return (
                          <Td key={z} className="text-right tabular-nums" title={q?.error ?? (q?.listAmount ? `List rate $${q.listAmount.toFixed(2)}` : undefined)}>
                            {q?.amount != null ? `$${q.amount.toFixed(2)}` : q?.error ? <span className="text-red-700">error</span> : <span className="text-gray-300">—</span>}
                          </Td>
                        );
                      })}
                    </Tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
      </div>
    </div>
  );
}
