"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Eye, Loader2, Play, Square, Trash2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyRow, TableWrap, Td, Th, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";

const API = "/api/tools/shopify-listings";
const n = (v: number) => v.toLocaleString("en-US");
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;

export type RunRow = {
  id: string;
  storeId: string;
  store: string;
  storeLive: boolean;
  status: "RUNNING" | "DONE" | "FAILED";
  mode: "PREVIEW" | "LIVE";
  trigger: string;
  startedBy: string | null;
  scanned: number;
  published: number;
  deleted: number;
  held: number;
  excluded: number;
  failed: number;
  /** Active products priced $0.00 moved to Draft. */
  drafted: number;
  error: string | null;
  /** While running: what it's doing and how far it is. */
  phase: string | null;
  progress: string | null;
  stopRequested: boolean;
  createdAt: string;
  finishedAt: string | null;
};
type StoreCard = { id: string; name: string; shopDomain: string; enabled: boolean; mode: "PREVIEW" | "LIVE"; channels: string[]; maxDeletesPerRun: number; lastRun: RunRow | null };

export function ModeBadge({ mode }: { mode: "PREVIEW" | "LIVE" }) {
  return mode === "LIVE" ? <Badge variant="success">Live</Badge> : <Badge variant="warning">Preview</Badge>;
}
function StatusBadge({ r }: { r: RunRow }) {
  if (r.status === "RUNNING") return <Badge variant="warning">Running</Badge>;
  if (r.status === "FAILED") return <Badge variant="destructive">Failed</Badge>;
  return r.error ? <Badge variant="warning">Done, with a note</Badge> : <Badge variant="success">Done</Badge>;
}

/** What a running run is doing now. */
function RunPhase({ r }: { r: RunRow }) {
  if (r.status !== "RUNNING") return null;
  return (
    <div className="flex items-center gap-1.5 text-xs text-blue-700">
      <Loader2 className="h-3.5 w-3.5 animate-spin" />
      {r.stopRequested ? "Stopping…" : `${r.phase ?? "Starting"}${r.progress ? `: ${r.progress}` : "…"}`}
    </div>
  );
}

/** What a run did (or, in preview, would do). */
function RunSummary({ r }: { r: RunRow }) {
  const preview = r.mode === "PREVIEW";
  if (r.status === "RUNNING") {
    return (
      <span className="space-y-1">
        <span className="block text-gray-700">{n(r.scanned)} products read from Shopify</span>
        <RunPhase r={r} />
      </span>
    );
  }
  return (
    <span className="text-gray-700">
      {n(r.scanned)} products checked · {preview ? "planned changes are in the log" : `${n(r.published)} added to channels · ${n(r.deleted)} deleted`}
      {r.drafted > 0 && (
        <>
          {" "}
          ·{" "}
          <Link href={`/tools/shopify-listings/log?run=${r.id}&status=ZERO_PRICE`} className="font-medium text-red-700 underline">
            {n(r.drafted)} priced $0.00 moved to Draft
          </Link>
        </>
      )}
      {r.held > 0 && <> · <span className="font-medium text-amber-700">{n(r.held)} held</span></>}
      {r.excluded > 0 && <> · {n(r.excluded)} excluded</>}
      {r.failed > 0 && <> · <span className="font-medium text-red-700">{n(r.failed)} failed</span></>}
    </span>
  );
}

export function OverviewClient({ stores, runs, schedule, canRun, canSettings }: { stores: StoreCard[]; runs: RunRow[]; schedule: { enabled: boolean; next: string | null }; canRun: boolean; canSettings: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [release, setRelease] = useState<RunRow | null>(null);
  const running = runs.some((r) => r.status === "RUNNING") || stores.some((s) => s.lastRun?.status === "RUNNING");

  // refresh while a run is going
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(t);
  }, [running, router]);

  async function start(storeId: string | undefined, mode: "PREVIEW" | "LIVE") {
    setBusy(`${storeId ?? "all"}-${mode}`);
    setNotice(null);
    try {
      const r = await apiFetch<{ runIds: string[]; errors: string[] }>(`${API}/runs`, { method: "POST", json: { storeId, mode } });
      setNotice(r.errors.length ? { type: "warning", text: `Started ${r.runIds.length}. ${r.errors.join(" ")}` } : { type: "success", text: mode === "PREVIEW" ? "Preview started: nothing will be changed in Shopify." : "Live run started." });
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function stop(r: RunRow) {
    setBusy(`stop-${r.id}`);
    setNotice(null);
    try {
      const res = await apiFetch<{ stopped: boolean }>(`${API}/runs/${r.id}/stop`, { method: "POST" });
      setNotice({ type: "info", text: res.stopped ? "The run had stopped responding; it's now marked as failed." : "Stopping: the run ends within a few seconds. Changes made so far stay in the log." });
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function releaseHeld(r: RunRow) {
    setBusy(`release-${r.id}`);
    try {
      const res = await apiFetch<{ deleted: number; failed: number; skipped: number }>(`${API}/runs/${r.id}/release`, { method: "POST" });
      setNotice({ type: res.failed || res.skipped ? "warning" : "success", text: `Deleted ${n(res.deleted)}.${res.skipped ? ` ${n(res.skipped)} no longer qualified and were left alone.` : ""}${res.failed ? ` ${n(res.failed)} failed (see the log).` : ""}` });
      setRelease(null);
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const stopButton = (r: RunRow) => (
    <Button size="sm" variant="outline" onClick={() => stop(r)} disabled={!!busy}>
      {busy === `stop-${r.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-4 w-4" />} Stop
    </Button>
  );

  return (
    <div className="space-y-6">
      {notice && <Alert variant={notice.type}>{notice.text}</Alert>}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Stores</CardTitle>
            <CardDescription>
              {schedule.enabled && schedule.next ? `Every enabled store is checked on the schedule; next ${formatDateTime(schedule.next)}.` : "The schedule is off: runs only start from here."}{" "}
              Preview records what would change without changing anything.
            </CardDescription>
          </div>
          {canRun && stores.some((s) => s.enabled) && (
            <Button variant="outline" onClick={() => start(undefined, "PREVIEW")} disabled={!!busy}>
              {busy === "all-PREVIEW" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />} Preview all stores
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {!stores.length ? (
            <Alert variant="info">
              No store is connected yet.{" "}
              {canSettings ? (
                <Link href="/tools/shopify-listings/settings" className="font-medium underline">
                  Add one in Settings
                </Link>
              ) : (
                "A manager adds stores in Settings."
              )}
              .
            </Alert>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {stores.map((s) => (
                <div key={s.id} className="rounded-lg border border-gray-200 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-gray-900">{s.name}</div>
                      <div className="text-xs text-gray-500">{s.shopDomain}</div>
                    </div>
                    <div className="flex gap-1">
                      {!s.enabled && <Badge variant="secondary">Off</Badge>}
                      <ModeBadge mode={s.mode} />
                    </div>
                  </div>
                  <div className="text-sm text-gray-600">
                    Adds to: {s.channels.length ? s.channels.join(", ") : <span className="text-amber-700">no channels chosen</span>} · up to {n(s.maxDeletesPerRun)} deletions per run
                  </div>
                  <div className="text-sm">
                    {s.lastRun ? (
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge r={s.lastRun} /> <span className="text-gray-500">{formatDateTime(s.lastRun.createdAt)}</span> {s.lastRun.mode === "PREVIEW" && <Badge variant="outline">Preview</Badge>}
                        </div>
                        <RunSummary r={s.lastRun} />
                        {s.lastRun.error && <p className="text-xs text-amber-700">{s.lastRun.error}</p>}
                      </div>
                    ) : (
                      <span className="text-gray-500">Not run yet.</span>
                    )}
                  </div>
                  {canRun && s.enabled && (
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => start(s.id, "PREVIEW")} disabled={!!busy}>
                        {busy === `${s.id}-PREVIEW` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />} Preview now
                      </Button>
                      {s.mode === "LIVE" && (
                        <Button size="sm" onClick={() => start(s.id, "LIVE")} disabled={!!busy}>
                          {busy === `${s.id}-LIVE` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Run live now
                        </Button>
                      )}
                      {s.lastRun?.status === "RUNNING" && !s.lastRun.stopRequested && stopButton(s.lastRun)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent runs</CardTitle>
          <CardDescription>The 25 newest. Products over a store&apos;s deletion cap are held until someone deletes them here.</CardDescription>
        </CardHeader>
        <CardContent>
          <TableWrap>
            <thead>
              <tr>
                <Th>Started</Th>
                <Th>Store</Th>
                <Th>Mode</Th>
                <Th>Status</Th>
                <Th>Result</Th>
                <Th>By</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {!runs.length && <EmptyRow colSpan={7}>No runs yet.</EmptyRow>}
              {runs.map((r) => (
                <Tr key={r.id}>
                  <Td className="whitespace-nowrap">{formatDateTime(r.createdAt)}</Td>
                  <Td>{r.store}</Td>
                  <Td>
                    <ModeBadge mode={r.mode} />
                  </Td>
                  <Td>
                    <StatusBadge r={r} />
                    {r.error && <div className="mt-1 max-w-xs text-xs text-gray-500">{r.error}</div>}
                  </Td>
                  <Td className="text-xs">
                    <RunSummary r={r} />
                  </Td>
                  <Td className="text-xs text-gray-500">{r.trigger === "schedule" ? "Schedule" : r.startedBy}</Td>
                  <Td className="whitespace-nowrap text-right">
                    <Link href={`/tools/shopify-listings/log?run=${r.id}`} className="text-sm text-blue-600 hover:underline">
                      Changes
                    </Link>
                    {canRun && r.status === "RUNNING" && !r.stopRequested && (
                      <span className="ml-2">
                        {stopButton(r)}
                      </span>
                    )}
                    {canRun && r.held > 0 && r.mode === "LIVE" && r.storeLive && r.status !== "RUNNING" && (
                      <Button size="sm" variant="destructive" className="ml-2" onClick={() => setRelease(r)} disabled={!!busy}>
                        <Trash2 className="h-4 w-4" /> Delete {n(r.held)} held
                      </Button>
                    )}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </TableWrap>
        </CardContent>
      </Card>

      <Dialog open={!!release} onOpenChange={(o) => !o && setRelease(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {release ? n(release.held) : ""} held products?</DialogTitle>
            <DialogDescription>
              These went over {release?.store}&apos;s deletion cap. Each one is checked again first (still a draft, every SKU still discontinued, not excluded), and a copy is saved in the log before it&apos;s deleted. Deleting can&apos;t be undone in Shopify.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRelease(null)}>
              Cancel
            </Button>
            <Link href={`/tools/shopify-listings/log?run=${release?.id}&status=HELD_CAP`} className="inline-flex h-9 items-center rounded-md border border-gray-300 px-4 text-sm text-gray-700 hover:bg-gray-50">
              Review them
            </Link>
            <Button variant="destructive" onClick={() => release && releaseHeld(release)} disabled={!!busy}>
              {busy?.startsWith("release") ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />} Delete them
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
