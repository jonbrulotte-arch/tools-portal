"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Clock, Download, Loader2, Play, Square, Trash2, Upload } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyRow, TableWrap, Td, Th, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { toCsv } from "@/lib/csv";
import { formatDateTime } from "@/lib/utils";

const API = "/api/tools/walmart-comms/sku-cleanup";
const ALL = "__all";

type Counts = { active: number; checked: number; found: number; retired: number; failed: number; missing: number; pending: number };
type ItemStatus = "FOUND" | "RETIRING" | "RETIRED" | "FAILED" | "SKIPPED" | "PENDING" | "MISSING";
export type RunRow = { id: string; status: "WAITING_REPORT" | "RUNNING" | "DONE" | "FAILED"; mode: "REVIEW" | "LIVE"; source: string; fileName: string | null; trigger: string; startedBy: string | null; createdAt: string; phase: string | null; progress: string | null; error: string | null; counts: Counts };
export type ItemRow = { id: string; sku: string; title: string; publishStatus: string; salsifyStatus: string | null; status: ItemStatus; detail: string | null; retiredAt: string | null; retiredBy: string | null };
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;

const STATUS_LABEL: Record<ItemStatus, string> = { FOUND: "To retire", RETIRING: "Retiring", RETIRED: "Retired", FAILED: "Failed", SKIPPED: "Skipped", PENDING: "Retirement pending", MISSING: "Not in Salsify" };
const STATUS_BADGE: Record<ItemStatus, "default" | "success" | "destructive" | "warning" | "secondary"> = { FOUND: "warning", RETIRING: "default", RETIRED: "success", FAILED: "destructive", SKIPPED: "secondary", PENDING: "secondary", MISSING: "secondary" };

function summary(r: RunRow) {
  const c = r.counts;
  const n = (x: number) => x.toLocaleString("en-US");
  const parts = [`${n(c.found)} to retire`, c.retired ? `${n(c.retired)} retired` : null, c.pending ? `${n(c.pending)} pending` : null, c.missing ? `${n(c.missing)} not in Salsify` : null, c.failed ? `${n(c.failed)} failed` : null].filter(Boolean);
  return `${n(c.active)} active listings: ${parts.join(", ")}`;
}

export function CleanupClient({
  runs,
  runId,
  status,
  items,
  itemCount,
  statusCounts,
  maxItems,
  canRun,
  canRetire,
  mode,
  maxPerRun,
  property,
  discontinuedValue,
  configured,
}: {
  runs: RunRow[];
  runId: string | null;
  status: ItemStatus | null;
  items: ItemRow[];
  itemCount: number;
  statusCounts: Partial<Record<ItemStatus, number>>;
  maxItems: number;
  canRun: boolean;
  canRetire: boolean;
  mode: "REVIEW" | "LIVE";
  maxPerRun: number;
  property: string;
  discontinuedValue: string;
  configured: boolean;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<{ all: boolean; skus: string[] } | null>(null);
  const active = runs.some((r) => r.status === "RUNNING" || r.status === "WAITING_REPORT");
  const working = runs.some((r) => r.status === "RUNNING");

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), working ? 3000 : 30_000);
    return () => clearInterval(t);
  }, [active, working, router]);

  const selected = runs.find((r) => r.id === runId) ?? null;
  const found = items.filter((i) => i.status === "FOUND");
  const foundTotal = statusCounts.FOUND ?? 0;
  const runFinished = !!selected && (selected.status === "DONE" || selected.status === "FAILED");
  const canPick = canRetire && runFinished && !active;
  const pickedSkus = found.filter((i) => picked.has(i.sku)).map((i) => i.sku);

  async function call<T>(key: string, fn: () => Promise<T>, ok: (r: T) => string) {
    setBusy(key);
    setNotice(null);
    try {
      const r = await fn();
      setNotice({ type: "success", text: ok(r) });
      return r;
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function scan() {
    const r = await call("scan", () => apiFetch<{ runId: string }>(`${API}/runs`, { method: "POST" }), () => (mode === "LIVE" ? "Started (Live: discontinued SKUs will be retired). Walmart takes 15–45 minutes to produce the report." : "Started. Walmart takes 15–45 minutes to produce the report; you can leave this page."));
    if (r) router.push(`?run=${r.runId}`);
    router.refresh();
  }

  async function upload(file: File) {
    const form = new FormData();
    form.set("file", file);
    const r = await call("upload", () => apiFetch<{ runId: string; rows: number }>(`${API}/runs/upload`, { method: "POST", body: form }), (x) => `Started with ${x.rows.toLocaleString("en-US")} listings from ${file.name}.`);
    if (fileRef.current) fileRef.current.value = "";
    if (r) router.push(`?run=${r.runId}`);
    router.refresh();
  }

  async function retire() {
    if (!confirm || !selected) return;
    const r = await call(
      "retire",
      () => apiFetch<{ count: number }>(`${API}/runs/${selected.id}/retire`, { method: "POST", json: confirm.all ? { all: true, confirm: true } : { skus: confirm.skus, confirm: true } }),
      (x) => `Retiring ${x.count.toLocaleString("en-US")} SKU${x.count === 1 ? "" : "s"} on Walmart.`,
    );
    setConfirm(null);
    if (r) setPicked(new Set());
    router.refresh();
  }

  async function stop(id: string) {
    await call("stop", () => apiFetch(`${API}/runs/${id}/stop`, { method: "POST" }), () => "Stopping.");
    router.refresh();
  }

  const show = (next: { run?: string | null; status?: string | null }) => {
    const q = new URLSearchParams();
    const r = next.run === undefined ? runId : next.run;
    const s = next.status === undefined ? status : next.status;
    if (r) q.set("run", r);
    if (s) q.set("status", s);
    setPicked(new Set());
    router.push(`?${q}`);
  };

  function exportCsv() {
    const csv = toCsv(
      ["sku", "product_name", "publish_status", "salsify_status", "result", "detail", "retired_at", "retired_by"],
      items.map((i) => [i.sku, i.title, i.publishStatus, i.salsifyStatus, STATUS_LABEL[i.status], i.detail, i.retiredAt, i.retiredBy]),
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `sku-clean-up-${selected?.createdAt.slice(0, 10) ?? "run"}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const toggle = (sku: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(sku);
    else next.delete(sku);
    setPicked(next);
  };
  const allPicked = found.length > 0 && found.every((i) => picked.has(i.sku));

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="max-w-3xl">
            <CardTitle className="flex items-center gap-2">
              <Trash2 className="h-5 w-5 text-blue-600" /> SKU Clean Up {mode === "LIVE" ? <Badge variant="destructive">Live</Badge> : <Badge variant="warning">Review</Badge>}
            </CardTitle>
            <CardDescription>
              Finds Walmart listings still in the assortment (Lifecycle ACTIVE, published or not) whose Salsify <strong>{property}</strong> is <strong>{discontinuedValue}</strong>, and retires them on Walmart. Walmart&apos;s API has no unpublish: retiring removes the listing, within 48 hours. Each SKU is checked in Salsify again just before it&apos;s retired.{" "}
              {mode === "LIVE" ? `In Live, a scan retires what it finds itself, unless it finds more than ${maxPerRun}.` : "In Review, a scan only lists them: pick the ones to retire."}
            </CardDescription>
          </div>
          {canRun && (
            <div className="flex flex-wrap items-center gap-2">
              <input ref={fileRef} type="file" accept=".csv,.zip" className="hidden" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
              <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={!!busy || active || !configured}>
                {busy === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Upload report…
              </Button>
              <Button onClick={scan} disabled={!!busy || active || !configured}>
                {busy === "scan" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Scan now
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {notice && <Alert variant={notice.type}>{notice.text}</Alert>}
          {!configured && <Alert variant="warning">Set the Salsify organization in Item ID Sync → Settings before scanning (SKU Clean Up uses the same organization and key).</Alert>}
          <TableWrap>
            <thead>
              <tr>
                <Th>Started</Th>
                <Th>Source</Th>
                <Th>Mode</Th>
                <Th>Result</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {!runs.length && <EmptyRow colSpan={5}>No scan yet. Scan now, or upload an Item report from Seller Center.</EmptyRow>}
              {runs.map((r) => (
                <Tr key={r.id} className={r.id === runId ? "bg-blue-50/50" : undefined}>
                  <Td className="whitespace-nowrap">
                    <button type="button" className="text-left text-blue-600 hover:underline" onClick={() => show({ run: r.id, status: null })}>
                      {formatDateTime(r.createdAt)}
                    </button>
                    <div className="text-xs text-gray-500">{r.trigger === "schedule" ? "Scheduled" : (r.startedBy ?? "Manual")}</div>
                  </Td>
                  <Td className="max-w-[14rem] text-sm">
                    {r.source === "upload" ? (
                      <span className="block truncate" title={r.fileName ?? undefined}>
                        Upload: {r.fileName}
                      </span>
                    ) : (
                      "Walmart report"
                    )}
                  </Td>
                  <Td>{r.mode === "LIVE" ? <Badge variant="destructive">Live</Badge> : <Badge variant="warning">Review</Badge>}</Td>
                  <Td className="text-sm">
                    {r.status === "RUNNING" || r.status === "WAITING_REPORT" ? (
                      <span className="flex items-center gap-2 text-blue-700">
                        {r.status === "WAITING_REPORT" ? <Clock className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin" />} {r.phase ?? "Running"}
                        {r.progress ? `: ${r.progress}` : ""}
                      </span>
                    ) : (
                      <div className={r.status === "FAILED" ? "text-red-700" : undefined}>{r.status === "FAILED" && !r.counts.active ? "Failed" : summary(r)}</div>
                    )}
                    {r.error && <div className="mt-1 text-xs text-red-700">{r.error}</div>}
                  </Td>
                  <Td className="text-right">
                    {(r.status === "RUNNING" || r.status === "WAITING_REPORT") && canRun && (
                      <Button size="sm" variant="outline" onClick={() => stop(r.id)} disabled={!!busy}>
                        {busy === "stop" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-4 w-4" />} Stop
                      </Button>
                    )}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </TableWrap>
        </CardContent>
      </Card>

      {selected && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>SKUs: {formatDateTime(selected.createdAt)}</CardTitle>
              <CardDescription>Discontinued SKUs found on Walmart, what happened to them, and active listings that aren&apos;t in Salsify (never retired). Listings that aren&apos;t discontinued aren&apos;t listed.</CardDescription>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-56">
                <Label>Show</Label>
                <Select value={status ?? ALL} onValueChange={(v) => show({ status: v === ALL ? null : v })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>Everything</SelectItem>
                    {(Object.keys(STATUS_LABEL) as ItemStatus[]).map((s) => (
                      <SelectItem key={s} value={s}>
                        {STATUS_LABEL[s]} ({(statusCounts[s] ?? 0).toLocaleString("en-US")})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button variant="outline" onClick={exportCsv} disabled={!items.length}>
                <Download className="h-4 w-4" /> Export CSV
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {canPick && foundTotal > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="destructive" disabled={!!busy || !pickedSkus.length} onClick={() => setConfirm({ all: false, skus: pickedSkus })}>
                  <Trash2 className="h-4 w-4" /> Retire selected ({pickedSkus.length})
                </Button>
                <Button variant="outline" disabled={!!busy} onClick={() => setConfirm({ all: true, skus: found.map((i) => i.sku) })}>
                  Retire all ({foundTotal.toLocaleString("en-US")})
                </Button>
              </div>
            )}
            <TableWrap>
              <thead>
                <tr>
                  {canPick && (
                    <Th className="w-10">
                      <Checkbox checked={allPicked} disabled={!found.length} onCheckedChange={(v) => setPicked(v ? new Set(found.map((i) => i.sku)) : new Set())} aria-label="Select all to retire" />
                    </Th>
                  )}
                  <Th>SKU</Th>
                  <Th>Walmart</Th>
                  <Th>Salsify</Th>
                  <Th>Result</Th>
                </tr>
              </thead>
              <tbody>
                {!items.length && <EmptyRow colSpan={canPick ? 5 : 4}>{selected.status === "DONE" || selected.status === "FAILED" ? "No discontinued SKU is active on Walmart." : "Nothing yet."}</EmptyRow>}
                {items.map((i) => (
                  <Tr key={i.id}>
                    {canPick && <Td>{i.status === "FOUND" && <Checkbox checked={picked.has(i.sku)} onCheckedChange={(v) => toggle(i.sku, !!v)} aria-label={`Select ${i.sku}`} />}</Td>}
                    <Td className="max-w-xs">
                      <div className="font-mono text-sm">{i.sku}</div>
                      <div className="truncate text-xs text-gray-500" title={i.title}>
                        {i.title}
                      </div>
                    </Td>
                    <Td className="text-xs">{i.publishStatus || "—"}</Td>
                    <Td className="text-xs">{i.salsifyStatus ?? "—"}</Td>
                    <Td>
                      <Badge variant={STATUS_BADGE[i.status]}>{STATUS_LABEL[i.status]}</Badge>
                      {i.retiredAt && (
                        <div className="mt-1 text-xs text-gray-500">
                          {formatDateTime(i.retiredAt)} by {i.retiredBy}
                        </div>
                      )}
                      {i.detail && i.status !== "RETIRED" && <div className="mt-1 max-w-sm text-xs text-gray-600">{i.detail}</div>}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </TableWrap>
            {itemCount > items.length && (
              <p className="text-xs text-gray-500">
                Showing the first {maxItems.toLocaleString("en-US")} of {itemCount.toLocaleString("en-US")}. Pick a result above to narrow the list.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Retire {(confirm?.all ? foundTotal : (confirm?.skus.length ?? 0)).toLocaleString("en-US")} SKU{(confirm?.all ? foundTotal : confirm?.skus.length) === 1 ? "" : "s"} on Walmart?
            </DialogTitle>
            <DialogDescription>Retiring removes the listings from walmart.com and the assortment, within 48 hours. It can&apos;t be undone from here: a listing would have to be set up again. Each SKU is checked in Salsify again first, and skipped if it&apos;s no longer {discontinuedValue}.</DialogDescription>
          </DialogHeader>
          {confirm && (
            <p className="font-mono text-xs text-gray-700">
              {confirm.skus.slice(0, 12).join(", ")}
              {(confirm.all ? foundTotal : confirm.skus.length) > 12 ? `, … and ${((confirm.all ? foundTotal : confirm.skus.length) - 12).toLocaleString("en-US")} more` : ""}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={busy === "retire"} onClick={retire}>
              {busy === "retire" && <Loader2 className="h-4 w-4 animate-spin" />} Retire on Walmart
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
