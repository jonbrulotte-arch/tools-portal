"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { TableWrap, Th, Td, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";

type Source = { key: string; label: string; active: boolean; lastCheckedAt: string | null; lastSuccessAt: string | null; lastError: string | null };
type TypeRow = { key: string; group: string; label: string; delivery: "off" | "immediate" | "digest"; recipients: number; week: number; last: { title: string; at: string } | null };
type CheckResult = { results: { source: string; ok: boolean; found: number; error: string | null; baseline: boolean }[]; emailError: string | null };

export const DELIVERY_LABEL = { off: "Off", immediate: "At once", digest: "Daily summary" } as const;

export function OverviewClient(props: { canRun: boolean; canManage: boolean; configured: boolean; scheduleOn: boolean; intervalMinutes: number; pending: number; failed: number; sources: Source[]; types: TypeRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: "success" | "error" | "warning"; text: string } | null>(null);

  async function checkNow() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await apiFetch<CheckResult>("/api/tools/walmart-comms/run", { method: "POST" });
      const found = r.results.reduce((n, x) => n + x.found, 0);
      const failed = r.results.filter((x) => !x.ok);
      const baseline = r.results.filter((x) => x.ok && x.baseline).map((x) => x.source);
      const parts = [
        `${found} new event${found === 1 ? "" : "s"}.`,
        baseline.length ? `First check of ${baseline.join(", ")}: recorded where things stand (older events aren't emailed).` : "",
        failed.length ? `Failed: ${failed.map((f) => `${f.source} (${f.error})`).join("; ")}` : "",
        r.emailError ? `Emails couldn't be sent: ${r.emailError}` : "",
      ].filter(Boolean);
      setMsg({ type: failed.length || r.emailError ? "warning" : "success", text: parts.join(" ") });
      router.refresh();
    } catch (err) {
      setMsg({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {!props.configured && (
        <Alert variant="info">
          The Walmart API keys aren&apos;t set yet, so nothing is checked.{" "}
          {props.canManage ? (
            <Link href="/tools/walmart-comms/settings" className="font-medium underline">
              Add them in Settings
            </Link>
          ) : (
            "Ask someone who manages the tool's settings to add them."
          )}
          .
        </Alert>
      )}
      {props.configured && !props.scheduleOn && <Alert variant="warning">Scheduled checks are off (Settings → Schedule). Only Check now reads Walmart.</Alert>}
      {props.failed > 0 && (
        <Alert variant="error">
          {props.failed} event{props.failed === 1 ? "" : "s"} this week couldn&apos;t be emailed.{" "}
          <Link href="/tools/walmart-comms/events?status=failed" className="font-medium underline">
            See them
          </Link>
          ; they&apos;re tried again at each check.
        </Alert>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div>
            <CardTitle>Checks</CardTitle>
            <CardDescription>
              {props.scheduleOn ? `Orders and returns every ${props.intervalMinutes} minutes, items hourly, performance and Buy Box daily.` : "Scheduled checks are off."} {props.pending > 0 && `${props.pending} event${props.pending === 1 ? "" : "s"} waiting to be emailed (at the next check or in the daily summary).`}
            </CardDescription>
          </div>
          {props.canRun && (
            <Button onClick={checkNow} disabled={busy || !props.configured}>
              <RefreshCw className={busy ? "h-4 w-4 animate-spin" : "h-4 w-4"} /> {busy ? "Checking…" : "Check now"}
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {msg && <Alert variant={msg.type}>{msg.text}</Alert>}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {props.sources.map((src) => (
              <div key={src.key} className="rounded-lg border border-gray-200 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-gray-900">{src.label}</span>
                  {!src.active ? (
                    <Badge variant="secondary">Not used</Badge>
                  ) : src.lastError ? (
                    <Badge variant="destructive">
                      <AlertTriangle className="h-3 w-3 mr-1" /> Failing
                    </Badge>
                  ) : src.lastSuccessAt ? (
                    <Badge variant="success">
                      <CheckCircle2 className="h-3 w-3 mr-1" /> OK
                    </Badge>
                  ) : (
                    <Badge variant="secondary">Not checked yet</Badge>
                  )}
                </div>
                <p className="text-xs text-gray-500 mt-1">{src.active ? (src.lastSuccessAt ? `Last success ${formatDateTime(src.lastSuccessAt)}` : "No successful check yet") : "No notification type uses it"}</p>
                {src.lastError && <p className="text-xs text-red-700 mt-1 line-clamp-3">{src.lastError}</p>}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Notification types</CardTitle>
          <CardDescription>What the tool found in the last 7 days, and how each type is emailed.</CardDescription>
        </CardHeader>
        <CardContent>
          <TableWrap>
            <thead>
              <tr>
                <Th>Type</Th>
                <Th>Emailed</Th>
                <Th className="text-right">Last 7 days</Th>
                <Th>Latest</Th>
              </tr>
            </thead>
            <tbody>
              {props.types.map((t) => (
                <Tr key={t.key}>
                  <Td>
                    <Link href={`/tools/walmart-comms/events?type=${t.key}`} className="font-medium text-gray-900 hover:text-blue-600">
                      {t.label}
                    </Link>
                    <span className="block text-xs text-gray-500">{t.group}</span>
                  </Td>
                  <Td>
                    <Badge variant={t.delivery === "off" ? "secondary" : t.delivery === "immediate" ? "default" : "purple"}>{DELIVERY_LABEL[t.delivery]}</Badge>
                    {t.delivery !== "off" && t.recipients === 0 && <span className="block text-xs text-red-700 mt-1">No recipients</span>}
                  </Td>
                  <Td className="text-right tabular-nums">{t.week}</Td>
                  <Td className="text-sm text-gray-600 max-w-md">
                    {t.last ? (
                      <>
                        <span className="line-clamp-1">{t.last.title}</span>
                        <span className="block text-xs text-gray-500">{formatDateTime(t.last.at)}</span>
                      </>
                    ) : (
                      <span className="text-gray-400">None yet</span>
                    )}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </TableWrap>
        </CardContent>
      </Card>
    </div>
  );
}
