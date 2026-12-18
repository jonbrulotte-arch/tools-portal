"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Languages, Loader2, Play, Square } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { InfoTip } from "@/components/ui/info-tip";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyRow, TableWrap, Td, Th, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";
import { HELP } from "@/lib/salsify-tasks/help-text";

const API = "/api/tools/salsify-tasks";

type Counts = { scanned: number; productsUpdated: number; translated: number; baselined: number; skipped: number; failed: number; languagesAdded: number };
export type RunRow = { id: string; status: "RUNNING" | "DONE" | "FAILED"; trigger: string; startedBy: string | null; createdAt: string; finishedAt: string | null; phase: string | null; progress: string | null; error: string | null; counts: Counts };
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;

const n = (x: number) => x.toLocaleString("en-US");

export function TranslationsClient({
  runs,
  canRun,
  canManage,
  hasOwnKey,
  keyUser,
  orgSet,
  nextRun,
  scheduleOn,
  properties,
  languages,
  sourceLocale,
  languageProperty,
  statusProperty,
  excludeValue,
  tracked,
}: {
  runs: RunRow[];
  canRun: boolean;
  canManage: boolean;
  hasOwnKey: boolean;
  keyUser: string | null;
  orgSet: boolean;
  nextRun: string | null;
  scheduleOn: boolean;
  properties: string[];
  languages: string[];
  sourceLocale: string;
  languageProperty: string;
  statusProperty: string;
  excludeValue: string;
  tracked: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [confirm, setConfirm] = useState(false);
  const running = runs.find((r) => r.status === "RUNNING") ?? null;

  // follow a running run
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [running, router]);

  async function start() {
    setBusy("run");
    setNotice(null);
    try {
      await apiFetch(`${API}/translations/runs`, { method: "POST" });
      setConfirm(false);
      setNotice({ type: "success", text: "The run has started. Progress shows below." });
      router.refresh();
    } catch (err) {
      setConfirm(false);
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function stop(id: string) {
    setBusy(`stop-${id}`);
    try {
      await apiFetch(`${API}/runs/${id}/stop`, { method: "POST" });
      setNotice({ type: "info", text: "Stopping: the run ends after the product it's on." });
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const noKey = !hasOwnKey && !keyUser;

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="max-w-3xl">
            <CardTitle className="flex items-center gap-2">
              <Languages className="h-5 w-5 text-blue-600" /> Translations
            </CardTitle>
            <CardDescription>
              Translates each product&apos;s English ({sourceLocale}) content into the languages its <strong>{languageProperty}</strong> lists, and writes the translations to Salsify. A product with a blank {languageProperty} is given every language below first. Products whose {statusProperty} is {excludeValue} are left alone.
              <InfoTip label="Which products">{HELP.products}</InfoTip>
            </CardDescription>
          </div>
          {canRun && (
            <div className="flex items-center gap-2">
              {running ? (
                <Button variant="outline" onClick={() => stop(running.id)} disabled={!!busy}>
                  {busy === `stop-${running.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-4 w-4" />} Stop
                </Button>
              ) : (
                <Button onClick={() => setConfirm(true)} disabled={!!busy || !orgSet || noKey} title={!orgSet ? "Set the Salsify organization in Settings first" : noKey ? "Add your Salsify key in My Profile first" : undefined}>
                  <Play className="h-4 w-4" /> Run now
                </Button>
              )}
            </div>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {notice && <Alert variant={notice.type}>{notice.text}</Alert>}
          {!orgSet && (
            <Alert variant="warning">
              The Salsify organization isn&apos;t set yet.{" "}
              {canManage ? (
                <Link href="/tools/salsify-tasks/settings" className="underline">
                  Open Settings
                </Link>
              ) : (
                "Ask an admin to set it up in Settings."
              )}
            </Alert>
          )}
          {canRun && !hasOwnKey && (
            <p className="text-xs text-amber-700">{keyUser ? `You have no Salsify key in My Profile: runs you start use ${keyUser}'s key.` : "You have no Salsify key in My Profile, and no key is chosen for scheduled runs (Settings → Salsify)."}</p>
          )}
          <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-gray-500">Schedule</dt>
              <dd className="font-medium text-gray-900">{scheduleOn && nextRun ? `Next run ${formatDateTime(nextRun)}` : "Off (Run now only)"}</dd>
            </div>
            <div>
              <dt className="text-gray-500">Languages</dt>
              <dd className="font-medium text-gray-900">{languages.join(", ")}</dd>
            </div>
            <div className="lg:col-span-2">
              <dt className="text-gray-500">
                Properties
                <InfoTip label="Lists and “|” lines">{HELP.lists}</InfoTip>
              </dt>
              <dd className="font-medium text-gray-900">{properties.join(", ")}</dd>
            </div>
          </dl>
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
            <strong>When a value is translated.</strong> {HELP.rules}
            {tracked > 0 && <span className="text-gray-500"> {n(tracked)} products are being tracked so far.</span>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent runs</CardTitle>
          <CardDescription>The last 25 runs. Open a run&apos;s values in the Log.</CardDescription>
        </CardHeader>
        <CardContent>
          <TableWrap>
            <thead>
              <tr>
                <Th>Started</Th>
                <Th>Status</Th>
                <Th className="text-right">Products</Th>
                <Th className="text-right">
                  Languages added
                  <InfoTip label="Languages added">{HELP.languagesAdded}</InfoTip>
                </Th>
                <Th className="text-right">
                  Translated
                  <InfoTip label="Translated">{HELP.translated}</InfoTip>
                </Th>
                <Th className="text-right">
                  Recorded
                  <InfoTip label="Recorded as current">{HELP.baselined}</InfoTip>
                </Th>
                <Th className="text-right">
                  Up to date
                  <InfoTip label="Up to date">{HELP.skipped}</InfoTip>
                </Th>
                <Th className="text-right">
                  Failed
                  <InfoTip label="Failed">{HELP.failed}</InfoTip>
                </Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {!runs.length && <EmptyRow colSpan={9}>No run yet. {canRun ? "Use Test translation in Settings on one product first, then Run now." : ""}</EmptyRow>}
              {runs.map((r) => (
                <Tr key={r.id}>
                  <Td className="whitespace-nowrap">
                    {formatDateTime(r.createdAt)}
                    <div className="text-xs text-gray-500">{r.trigger === "schedule" ? "Scheduled" : (r.startedBy ?? "Manual")}</div>
                  </Td>
                  <Td className="max-w-sm">
                    {r.status === "RUNNING" ? (
                      <span className="flex items-center gap-2 text-sm text-blue-700">
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> {r.phase ?? "Running"}
                        {r.progress ? `: ${r.progress}` : ""}
                      </span>
                    ) : r.status === "DONE" ? (
                      <Badge variant="success">Done</Badge>
                    ) : (
                      <Badge variant="destructive">Failed</Badge>
                    )}
                    {r.error && <div className={`mt-1 text-xs ${r.status === "FAILED" ? "text-red-700" : "text-amber-700"}`}>{r.error}</div>}
                  </Td>
                  <Td className="text-right tabular-nums">
                    {n(r.counts.scanned)}
                    {r.counts.productsUpdated > 0 && <div className="text-xs text-gray-500">{n(r.counts.productsUpdated)} updated</div>}
                  </Td>
                  <Td className="text-right tabular-nums">{n(r.counts.languagesAdded)}</Td>
                  <Td className="text-right tabular-nums">{n(r.counts.translated)}</Td>
                  <Td className="text-right tabular-nums">{n(r.counts.baselined)}</Td>
                  <Td className="text-right tabular-nums">{n(r.counts.skipped)}</Td>
                  <Td className={`text-right tabular-nums ${r.counts.failed ? "text-red-700" : ""}`}>{n(r.counts.failed)}</Td>
                  <Td className="text-right">
                    {(r.counts.translated > 0 || r.counts.failed > 0 || r.counts.languagesAdded > 0) && (
                      <Link href={`/tools/salsify-tasks/log?run=${r.id}`} className="text-sm text-blue-600 hover:underline">
                        Log
                      </Link>
                    )}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </TableWrap>
        </CardContent>
      </Card>

      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Translate and write to Salsify now?</DialogTitle>
            <DialogDescription>
              Missing translations, and translations whose English has changed, are translated with Google Translate and written straight to Salsify. Existing translations seen for the first time are kept. You can stop the run at any time.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button onClick={start} disabled={busy === "run"}>
              {busy === "run" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Run now
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
