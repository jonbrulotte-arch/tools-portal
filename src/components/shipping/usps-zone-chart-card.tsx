"use client";

import { InfoTip } from "@/components/ui/info-tip";
import { SETTINGS_HELP as H } from "@/components/shipping/help-text";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw, Upload } from "lucide-react";
import type { RefreshResult } from "@/lib/shipping/usps-zones";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { apiFetch } from "@/lib/client-fetch";

export type ZoneChartInfo = {
  fileName: string;
  effectiveDate: string | null;
  uploadedAt: string;
  uploadedBy: string;
  origins: number;
  stale: boolean;
  refreshedAt: string | null;
  refreshResult: RefreshResult | null;
} | null;

/** "Las Vegas, NV: no changes; Groveport, OH: 3 destination prefixes changed zone". */
export function refreshSummary(r: RefreshResult): string {
  return r.warehouses
    .map((w) => `${w.name}: ${w.error ? `not refreshed (${w.error})` : w.added ? "added" : w.changed ? `${w.changed} destination prefix${w.changed === 1 ? "" : "es"} changed zone` : "no changes"}`)
    .join("; ");
}

const day = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Settings → USPS zone chart: upload USPS's National Zone Charts Matrix. */
export function UspsZoneChartCard({ chart }: { chart: ZoneChartInfo }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "refresh" | null>(null);
  const [msg, setMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  async function refresh() {
    setBusy("refresh");
    setMsg(null);
    try {
      const r = await apiFetch<RefreshResult>("/api/tools/shipping-rates/settings/usps-zone-chart/refresh", { method: "POST" });
      setMsg({ type: r.warehouses.some((w) => w.error) ? "error" : "success", text: `Refreshed from USPS${r.effectiveDate ? ` (effective ${day(r.effectiveDate)})` : ""}. ${refreshSummary(r)}.` });
      router.refresh();
    } catch (err) {
      setMsg({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function upload(file: File) {
    setBusy("upload");
    setMsg(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await apiFetch<{ effectiveDate: string | null; origins: number }>("/api/tools/shipping-rates/settings/usps-zone-chart", { method: "POST", body: fd });
      setMsg({ type: "success", text: `Zone chart saved: ${r.origins} origin ZIP prefixes${r.effectiveDate ? `, effective ${day(r.effectiveDate)}` : ""}. Process the cost report again to zone its USPS labels with it.` });
      router.refresh();
    } catch (err) {
      setMsg({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          USPS zone chart<InfoTip label="USPS zone chart">{H.zoneChart}</InfoTip>
        </CardTitle>
        <CardDescription>
          The USPS zone between 3-digit ZIP prefixes. With it, and a destination ZIP column in the cost report, each USPS label gets its real USPS zone instead of one estimated from UPS invoices or distance, and quote runs
          also price USPS at each USPS zone. <strong>Refresh from USPS</strong> reads each warehouse&apos;s current chart from USPS&apos;s online Domestic Zone Chart (postcalc.usps.com); it also runs on its own once a month.
          Uploading USPS&apos;s National Zone Charts Matrix (from PostalPro) adds every other origin, which this tool doesn&apos;t need.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {chart ? (
          <p className="text-sm text-gray-700">
            <span className="font-medium text-gray-900">{chart.fileName}</span>
            {chart.effectiveDate ? `, effective ${day(chart.effectiveDate)}` : ""} · {chart.origins} origin prefixes · uploaded {day(chart.uploadedAt)} by {chart.uploadedBy}
          </p>
        ) : (
          <p className="text-sm text-gray-500">No zone chart yet: USPS labels are zoned from UPS invoices and distance.</p>
        )}
        {chart?.refreshResult && (
          <p className="text-sm text-gray-700">
            {chart.refreshedAt ? `Last refreshed from USPS ${day(chart.refreshedAt)}` : "Never refreshed from USPS"}
            {chart.refreshResult.attemptedAt !== chart.refreshedAt ? ` · last attempt ${day(chart.refreshResult.attemptedAt)}` : ""}: {refreshSummary(chart.refreshResult)}.
          </p>
        )}
        {chart?.stale && <Alert variant="warning">This chart is over a year old. Press Refresh from USPS to bring our warehouses&apos; zones up to date.</Alert>}
        <div className="flex flex-wrap gap-3">
          <Button type="button" onClick={refresh} disabled={busy !== null}>
            {busy === "refresh" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} {busy === "refresh" ? "Refreshing…" : "Refresh from USPS"}
          </Button>
          <Button type="button" variant="outline" onClick={() => fileRef.current?.click()} disabled={busy !== null}>
            {busy === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} {busy === "upload" ? "Uploading…" : "Upload the zone chart file"}
          </Button>
        </div>
        <input ref={fileRef} type="file" accept=".zip,.txt" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        {msg && <Alert variant={msg.type}>{msg.text}</Alert>}
      </CardContent>
    </Card>
  );
}
