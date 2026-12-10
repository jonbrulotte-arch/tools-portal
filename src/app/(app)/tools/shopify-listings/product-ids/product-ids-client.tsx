"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Fingerprint, Loader2, Play, Square } from "lucide-react";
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

const API = "/api/tools/shopify-listings/product-ids";
const ALL = "__all";

type Counts = { products: number; records: number; written: number; unchanged: number; missing: number; conflicts: number; failed: number };
export type RunRow = { id: string; store: string; status: "RUNNING" | "DONE" | "FAILED"; mode: "PREVIEW" | "LIVE"; full: boolean; trigger: string; startedBy: string | null; createdAt: string; finishedAt: string | null; phase: string | null; progress: string | null; error: string | null; counts: Counts };
export type ChangeRow = { id: string; record: string; kind: string; productId: string; variantId: string | null; title: string; before: string[]; after: string | null; status: "PREVIEW" | "DONE" | "FAILED" | "MISSING" | "CONFLICT"; detail: string | null };
type StoreRow = { id: string; name: string; mode: "PREVIEW" | "LIVE"; enabled: boolean; shopDomain: string };
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;

const STATUS_LABEL: Record<ChangeRow["status"], string> = { PREVIEW: "Would write", DONE: "Written", FAILED: "Failed", MISSING: "Not in Salsify", CONFLICT: "Conflict" };
const STATUS_BADGE: Record<ChangeRow["status"], "default" | "success" | "destructive" | "warning" | "secondary"> = { PREVIEW: "default", DONE: "success", FAILED: "destructive", MISSING: "secondary", CONFLICT: "warning" };
const KIND_LABEL: Record<string, string> = { standalone: "Standalone", parent: "Parent", variant: "Variant" };

/** "1,204 products · 1,530 records: 12 written, 1,500 unchanged, …" */
function summary(r: RunRow) {
  const c = r.counts;
  const n = (x: number) => x.toLocaleString("en-US");
  const parts = [r.mode === "PREVIEW" && r.status === "DONE" ? null : `${n(c.written)} written`, `${n(c.unchanged)} unchanged`, c.missing ? `${n(c.missing)} not in Salsify` : null, c.conflicts ? `${n(c.conflicts)} conflict${c.conflicts === 1 ? "" : "s"}` : null, c.failed ? `${n(c.failed)} failed` : null].filter(Boolean);
  return `${n(c.products)} products · ${n(c.records)} records: ${parts.join(", ")}`;
}

export function ProductIdsClient({
  stores,
  runs,
  runId,
  status,
  changes,
  changeCount,
  statusCounts,
  maxChanges,
  canRun,
  property,
  hasOwnKey,
}: {
  stores: StoreRow[];
  runs: RunRow[];
  runId: string | null;
  status: ChangeRow["status"] | null;
  changes: ChangeRow[];
  changeCount: number;
  statusCounts: Partial<Record<ChangeRow["status"], number>>;
  maxChanges: number;
  canRun: boolean;
  property: string;
  hasOwnKey: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [storeId, setStoreId] = useState(ALL);
  const [full, setFull] = useState(false);
  const running = runs.some((r) => r.status === "RUNNING");

  // follow a running sync
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [running, router]);

  const enabled = stores.filter((s) => s.enabled);
  const target = storeId === ALL ? null : stores.find((s) => s.id === storeId);
  const live = target ? target.mode === "LIVE" : enabled.some((s) => s.mode === "LIVE");

  async function sync(mode: "PREVIEW" | "LIVE") {
    setBusy(mode);
    setNotice(null);
    try {
      const r = await apiFetch<{ runIds: string[]; errors: string[] }>(`${API}/runs`, { method: "POST", json: { ...(target ? { storeId: target.id } : {}), mode, full } });
      setNotice(r.errors.length ? { type: "warning", text: `Started ${r.runIds.length}. ${r.errors.join(" ")}` } : { type: "success", text: `Started ${r.runIds.length === 1 ? "the sync" : `${r.runIds.length} syncs`}.` });
      router.push(`?run=${r.runIds[0]}`);
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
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

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="max-w-3xl">
            <CardTitle className="flex items-center gap-2">
              <Fingerprint className="h-5 w-5 text-blue-600" /> Product ID Sync
            </CardTitle>
            <CardDescription>
              Writes each Shopify store&apos;s IDs to Salsify&apos;s <strong>{property}</strong> property as <code>prefix|ID</code>, one value per store. Matched by SKU: a standalone product and a parent record get the Shopify product ID; each variant gets its Shopify variant ID. Only new or changed values are read and written.
            </CardDescription>
          </div>
          {canRun && (
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-56">
                <Label>Store</Label>
                <Select value={storeId} onValueChange={setStoreId}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>Every store with the sync on</SelectItem>
                    {stores.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                        {s.enabled ? "" : " (off)"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button variant="outline" onClick={() => sync("PREVIEW")} disabled={!!busy || !stores.length}>
                {busy === "PREVIEW" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Preview
              </Button>
              <Button onClick={() => sync("LIVE")} disabled={!!busy || !live} title={live ? undefined : "No live store: switch a store to Live first"}>
                {busy === "LIVE" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Sync now
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {notice && <Alert variant={notice.type}>{notice.text}</Alert>}
          {canRun && (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-gray-700">
              <label className="flex items-center gap-3">
                <Switch checked={full} onCheckedChange={setFull} /> Check every record (also re-reads records whose value hasn&apos;t changed in Shopify)
              </label>
              {!hasOwnKey && <span className="text-xs text-amber-700">You have no Salsify key in My Profile: the key chosen for scheduled runs (Settings → Salsify) is used.</span>}
            </div>
          )}
          <TableWrap>
            <thead>
              <tr>
                <Th>Started</Th>
                <Th>Store</Th>
                <Th>Mode</Th>
                <Th>Result</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {!runs.length && <EmptyRow colSpan={5}>No sync yet. Give a store an ID prefix and turn its sync on below, then run a preview.</EmptyRow>}
              {runs.map((r) => (
                <Tr key={r.id} className={r.id === runId ? "bg-blue-50/50" : undefined}>
                  <Td className="whitespace-nowrap">
                    <button type="button" className="text-left text-blue-600 hover:underline" onClick={() => show({ run: r.id, status: null })}>
                      {formatDateTime(r.createdAt)}
                    </button>
                    <div className="text-xs text-gray-500">{r.trigger === "schedule" ? "Scheduled" : (r.startedBy ?? "Manual")}</div>
                  </Td>
                  <Td>{r.store}</Td>
                  <Td>
                    {r.mode === "LIVE" ? <Badge variant="success">Live</Badge> : <Badge variant="warning">Preview</Badge>} {r.full && <Badge variant="secondary">Every record</Badge>}
                  </Td>
                  <Td className="text-sm">
                    {r.status === "RUNNING" ? (
                      <span className="flex items-center gap-2 text-blue-700">
                        <Loader2 className="h-4 w-4 animate-spin" /> {r.phase ?? "Running"}
                        {r.progress ? `: ${r.progress}` : ""}
                      </span>
                    ) : (
                      <div className={r.status === "FAILED" ? "text-red-700" : undefined}>{r.status === "FAILED" && !r.counts.records ? "Failed" : summary(r)}</div>
                    )}
                    {r.error && <div className="mt-1 text-xs text-red-700">{r.error}</div>}
                  </Td>
                  <Td className="text-right">
                    {r.status === "RUNNING" && canRun && (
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
              <CardTitle>
                Records: {selected.store}, {formatDateTime(selected.createdAt)}
              </CardTitle>
              <CardDescription>What the sync wrote{selected.mode === "PREVIEW" ? " (in a preview: would write)" : ""}, and records it couldn&apos;t. Unchanged records aren&apos;t listed.</CardDescription>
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
                  <Th>Salsify record</Th>
                  <Th>Shopify</Th>
                  <Th>Before</Th>
                  <Th>Store value</Th>
                  <Th>Result</Th>
                </tr>
              </thead>
              <tbody>
                {!changes.length && <EmptyRow colSpan={5}>{selected.status === "RUNNING" ? "Nothing yet." : "Nothing to show: every record already had the right value."}</EmptyRow>}
                {changes.map((c) => (
                  <Tr key={c.id}>
                    <Td>
                      <div className="font-mono text-sm">{c.record}</div>
                      <div className="text-xs text-gray-500">{KIND_LABEL[c.kind] ?? c.kind}</div>
                    </Td>
                    <Td className="max-w-xs">
                      <div className="truncate text-sm" title={c.title}>
                        {c.title}
                      </div>
                      <div className="text-xs text-gray-500">
                        Product {c.productId}
                        {c.variantId ? ` · variant ${c.variantId}` : ""}
                      </div>
                    </Td>
                    <Td className="max-w-xs text-xs text-gray-600">{c.before.length ? c.before.join(", ") : "—"}</Td>
                    <Td className="font-mono text-xs">{c.after ?? "—"}</Td>
                    <Td>
                      <Badge variant={STATUS_BADGE[c.status]}>{STATUS_LABEL[c.status]}</Badge>
                      {c.detail && c.status !== "DONE" && c.status !== "PREVIEW" && <div className="mt-1 max-w-xs text-xs text-gray-600">{c.detail}</div>}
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
