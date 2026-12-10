"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { apiFetch } from "@/lib/client-fetch";

export type ZoneChartInfo = { fileName: string; effectiveDate: string | null; uploadedAt: string; uploadedBy: string; origins: number; stale: boolean } | null;

const day = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Settings → USPS zone chart: upload USPS's National Zone Charts Matrix. */
export function UspsZoneChartCard({ chart }: { chart: ZoneChartInfo }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  async function upload(file: File) {
    setBusy(true);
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
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>USPS zone chart</CardTitle>
        <CardDescription>
          USPS&apos;s National Zone Charts Matrix gives the USPS zone between any two 3-digit ZIP prefixes. With it, and a destination ZIP column in the cost report, each USPS label gets its real USPS zone instead of one
          estimated from UPS invoices or distance, and quote runs also price USPS at each USPS zone. Download the newest &quot;National Zone Charts Matrix&quot; zip from USPS PostalPro (postalpro.usps.com) and upload it as it is.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {chart ? (
          <p className="text-sm text-gray-700">
            <span className="font-medium text-gray-900">{chart.fileName}</span>
            {chart.effectiveDate ? `, effective ${day(chart.effectiveDate)}` : ""} · {chart.origins} origin prefixes · uploaded {day(chart.uploadedAt)} by {chart.uploadedBy}
          </p>
        ) : (
          <p className="text-sm text-gray-500">No zone chart uploaded: USPS labels are zoned from UPS invoices and distance.</p>
        )}
        {chart?.stale && <Alert variant="warning">This chart is over a year old. USPS updates the matrix, so download the newest one from PostalPro and upload it.</Alert>}
        <Button type="button" variant="outline" onClick={() => fileRef.current?.click()} disabled={busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} {busy ? "Uploading…" : chart ? "Upload a newer chart" : "Upload the zone chart"}
        </Button>
        <input ref={fileRef} type="file" accept=".zip,.txt" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        {msg && <Alert variant={msg.type}>{msg.text}</Alert>}
      </CardContent>
    </Card>
  );
}
