"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Clock, Loader2, Play, RefreshCw, Square, Upload } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyRow, TableWrap, Td, Th, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";

const API = "/api/tools/walmart-comms/item-sync";
const ALL = "__all";

type Values = { itemId?: string; itemName?: string; status?: string; category?: string };
type Properties = { itemId: string; itemName: string; status: string; category: string };
type Counts = { rows: number; changed: number; unchanged: number; missing: number; failed: number };
export type RunRow = { id: string; status: "WAITING_REPORT" | "RUNNING" | "DONE" | "FAILED"; mode: "PREVIEW" | "LIVE"; source: string; fileName: string | null; full: boolean; trigger: string; startedBy: string | null; createdAt: string; phase: string | null; progress: string | null; error: string | null; counts: Counts };
export type ChangeRow = { id: string; sku: string; title: string; status: "PREVIEW" | "DONE" | "FAILED" | "MISSING"; before: Values; after: Values; detail: string | null };
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;

const STATUS_LABEL: Record<ChangeRow["status"], string> = { PREVIEW: "Would write", DONE: "Written", FAILED: "Failed", MISSING: "Not in Salsify" };
const STATUS_BADGE: Record<ChangeRow["status"], "default" | "success" | "destructive" | "secondary"> = { PREVIEW: "default", DONE: "success", FAILED: "destructive", MISSING: "secondary" };
const KEYS = ["itemId", "itemName", "status", "category"] as const;

function summary(r: RunRow) {
  const c = r.counts;
  const n = (x: number) => x.toLocaleString("en-US");
  const parts = [`${n(c.changed)} ${r.mode === "PREVIEW" ? "to update" : "updated"}`, `${n(c.unchanged)} unchanged`, c.missing ? `${n(c.missing)} not in Salsify` : null, c.failed ? `${n(c.failed)} failed` : null].filter(Boolean);
  return `${n(c.rows)} Walmart items: ${parts.join(", ")}`;
}

export function ItemSyncClient({
  runs,
  runId,
  status,
  changes,
  changeCount,
  statusCounts,
  maxChanges,
  canRun,
  mode,
  properties,
  configured,
  hasOwnKey,
}: {
  runs: RunRow[];
  runId: string | null;
  status: ChangeRow["status"] | null;
  changes: ChangeRow[];
  changeCount: number;
  statusCounts: Partial<Record<ChangeRow["status"], number>>;
  maxChanges: number;
  canRun: boolean;
  mode: "PREVIEW" | "LIVE";
  properties: Properties;
  configured: boolean;
  hasOwnKey: boolean;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [full, setFull] = useState(false);
  const active = runs.some((r) => r.status === "RUNNING" || r.status === "WAITING_REPORT");
  const working = runs.some((r) => r.status === "RUNNING");

  // follow a run: every 3 s while working, every 30 s while waiting for Walmart's report
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), working ? 3000 : 30_000);
    return () => clearInterval(t);
  }, [active, working, router]);

  async function runNow() {
    setBusy("run");
    setNotice(null);
    try {
      const r = await apiFetch<{ runId: string }>(`${API}/runs`, { method: "POST", json: { full } });
      setNotice({ type: "success", text: "Started. Walmart usually takes 15–45 minutes to produce the report; you can leave this page." });
      router.push(`?run=${r.runId}`);
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function upload(file: File) {
    setBusy("upload");
    setNotice(null);
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("full", String(full));
      const r = await apiFetch<{ runId: string; rows: number }>(`${API}/runs/upload`, { method: "POST", body: form });
      setNotice({ type: "success", text: `Started with ${r.rows.toLocaleString("en-US")} items from ${file.name}.` });
      router.push(`?run=${r.runId}`);
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function stop(id: string) {
    setBusy(`stop-${id}`);
    try {
      await apiFetch(`${API}/runs/${id}/stop`, { method: "POST" });
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const show = (next: { run?: string | null; status?: string | null }) => {
    const q = new URLSearchParams();
    const r = next.run === undefined ? runId : next.run;
    const s = next.status === undefined ? status : next.status;
    if (r) q.set("run", r);
    if (s) q.set("status", s);
    router.push(`?${q}`);
  };
  const selected = runs.find((r) => r.id === runId) ?? null;
  const label: Record<(typeof KEYS)[number], string> = properties;

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="max-w-3xl">
            <CardTitle className="flex items-center gap-2">
              <RefreshCw className="h-5 w-5 text-blue-600" /> Item ID Sync {mode === "LIVE" ? <Badge variant="success">Live</Badge> : <Badge variant="warning">Preview</Badge>}
            </CardTitle>
            <CardDescription>
              Reads Walmart&apos;s Item report and writes each item to Salsify, matched by SKU = Salsify product ID: <strong>{properties.itemId}</strong> = Item ID, <strong>{properties.itemName}</strong> = Product Name, <strong>{properties.status}</strong> = Lifecycle Status - Publish Status, <strong>{properties.category}</strong> = Lagtime Category.
              {mode === "PREVIEW" ? " In preview nothing is written: the changes are only listed." : ""} Only new or changed values are written.
            </CardDescription>
          </div>
          {canRun && (
            <div className="flex flex-wrap items-center gap-2">
              <input ref={fileRef} type="file" accept=".csv,.zip" className="hidden" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
              <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={!!busy || active || !configured}>
                {busy === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Upload report…
              </Button>
              <Button onClick={runNow} disabled={!!busy || active || !configured}>
                {busy === "run" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Run now
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {notice && <Alert variant={notice.type}>{notice.text}</Alert>}
          {!configured && <Alert variant="warning">Set the Salsify organization in Settings below before running.</Alert>}
          {canRun && (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-gray-700">
              <label className="flex items-center gap-3">
                <Switch checked={full} onCheckedChange={setFull} /> Check every product (also re-reads items unchanged since they were last confirmed)
              </label>
              {!hasOwnKey && <span className="text-xs text-amber-700">You have no Salsify key in My Profile: the key chosen for scheduled runs is used.</span>}
            </div>
          )}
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
              {!runs.length && <EmptyRow colSpan={5}>No run yet. Set up Salsify below, then Run now (in preview) or upload an Item report from Seller Center.</EmptyRow>}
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
                  <Td>
                    {r.mode === "LIVE" ? <Badge variant="success">Live</Badge> : <Badge variant="warning">Preview</Badge>} {r.full && <Badge variant="secondary">Every product</Badge>}
                  </Td>
                  <Td className="text-sm">
                    {r.status === "RUNNING" || r.status === "WAITING_REPORT" ? (
                      <span className="flex items-center gap-2 text-blue-700">
                        {r.status === "WAITING_REPORT" ? <Clock className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin" />} {r.phase ?? "Running"}
                        {r.progress ? `: ${r.progress}` : ""}
                      </span>
                    ) : (
                      <div className={r.status === "FAILED" ? "text-red-700" : undefined}>{r.status === "FAILED" && !r.counts.rows ? "Failed" : summary(r)}</div>
                    )}
                    {r.error && <div className="mt-1 text-xs text-red-700">{r.error}</div>}
                  </Td>
                  <Td className="text-right">
                    {(r.status === "RUNNING" || r.status === "WAITING_REPORT") && canRun && (
                      <Button size="sm" variant="outline" onClick={() => stop(r.id)} disabled={!!busy}>
                        {busy === `stop-${r.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-4 w-4" />} Stop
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
              <CardTitle>Products: {formatDateTime(selected.createdAt)}</CardTitle>
              <CardDescription>What the run wrote{selected.mode === "PREVIEW" ? " (in a preview: would write)" : ""}, and items it couldn&apos;t. Only the values that change are shown; unchanged items aren&apos;t listed.</CardDescription>
            </div>
            <div className="w-56">
              <Label>Show</Label>
              <Select value={status ?? ALL} onValueChange={(v) => show({ status: v === ALL ? null : v })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Everything</SelectItem>
                  {(Object.keys(STATUS_LABEL) as ChangeRow["status"][]).map((s) => (
                    <SelectItem key={s} value={s}>
                      {STATUS_LABEL[s]} ({(statusCounts[s] ?? 0).toLocaleString("en-US")})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            <TableWrap>
              <thead>
                <tr>
                  <Th>SKU</Th>
                  <Th>Changes</Th>
                  <Th>Result</Th>
                </tr>
              </thead>
              <tbody>
                {!changes.length && <EmptyRow colSpan={3}>{selected.status === "DONE" || selected.status === "FAILED" ? "Nothing to show: every item already had the right values." : "Nothing yet."}</EmptyRow>}
                {changes.map((c) => (
                  <Tr key={c.id}>
                    <Td className="max-w-xs">
                      <div className="font-mono text-sm">{c.sku}</div>
                      <div className="truncate text-xs text-gray-500" title={c.title}>
                        {c.title}
                      </div>
                    </Td>
                    <Td className="text-xs">
                      {c.status === "MISSING" ? (
                        <span className="text-gray-500">Walmart item {c.after.itemId || "—"}</span>
                      ) : (
                        <dl className="space-y-1">
                          {KEYS.filter((k) => c.after[k]).map((k) => (
                            <div key={k}>
                              <dt className="inline font-medium text-gray-700">{label[k]}: </dt>
                              <dd className="inline">
                                <span className="text-gray-500 line-through">{c.before[k] || "(blank)"}</span> → <span className="text-gray-900">{c.after[k]}</span>
                              </dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </Td>
                    <Td>
                      <Badge variant={STATUS_BADGE[c.status]}>{STATUS_LABEL[c.status]}</Badge>
                      {c.detail && c.status === "FAILED" && <div className="mt-1 max-w-xs text-xs text-gray-600">{c.detail}</div>}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </TableWrap>
            {changeCount > changes.length && (
              <p className="text-xs text-gray-500">
                Showing the first {maxChanges.toLocaleString("en-US")} of {changeCount.toLocaleString("en-US")}. Pick a result above to narrow the list.
              </p>
            )}
          </CardContent>
        </Card>
      )}
    </>
  );
}
