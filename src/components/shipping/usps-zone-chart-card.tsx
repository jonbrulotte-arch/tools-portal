"use client";

import { InfoTip } from "@/components/ui/info-tip";
import { SETTINGS_HELP as H } from "@/components/shipping/help-text";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw } from "lucide-react";
import type { RefreshResult } from "@/lib/shipping/usps-zones";
import { originPlaces } from "@/lib/shipping/zone-chart-text";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { apiFetch } from "@/lib/client-fetch";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { hourLabel, ordinal, TIMEZONES } from "@/lib/timezone";
import type { ZoneRefreshSettings } from "@/lib/settings";

export type ZoneChartInfo = {
  fileName: string;
  effectiveDate: string | null;
  uploadedAt: string;
  uploadedBy: string;
  origins: number;
  originPrefixes: string[];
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

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Settings → USPS zone chart: refresh from USPS now, the refresh schedule, and what's stored. */
export function UspsZoneChartCard({ chart, schedule, onScheduleChange }: { chart: ZoneChartInfo; schedule: ZoneRefreshSettings; onScheduleChange: (s: ZoneRefreshSettings) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const set = (patch: Partial<ZoneRefreshSettings>) => onScheduleChange({ ...schedule, ...patch });

  async function refresh() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await apiFetch<RefreshResult>("/api/tools/shipping-rates/settings/usps-zone-chart/refresh", { method: "POST" });
      setMsg({ type: r.warehouses.some((w) => w.error) ? "error" : "success", text: `Refreshed from USPS${r.effectiveDate ? ` (effective ${day(r.effectiveDate)})` : ""}. ${refreshSummary(r)}.` });
      router.refresh();
    } catch (err) {
      setMsg({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          USPS zone chart<InfoTip label="USPS zone chart">{H.zoneChart}</InfoTip>
        </CardTitle>
        <CardDescription>
          The USPS zone from each of our warehouses to every 3-digit ZIP prefix, read from USPS&apos;s online Domestic Zone Chart (postcalc.usps.com) on the schedule below, or now with{" "}
          <strong>Refresh from USPS</strong>. With it, and a destination ZIP column in the cost report, each USPS label gets its real USPS zone instead of one estimated from UPS invoices or distance, and quote runs also
          price USPS at each USPS zone.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {chart ? (
          <p className="text-sm text-gray-700">
            <span className="font-medium text-gray-900">Zones from {originPlaces(chart.originPrefixes, chart.refreshResult)}</span>
            {chart.effectiveDate ? ` · USPS chart effective ${day(chart.effectiveDate)}` : ""} · set up {day(chart.uploadedAt)} by {chart.uploadedBy}
          </p>
        ) : (
          <p className="text-sm text-gray-500">No zone chart yet: press Refresh from USPS. Until then USPS labels are zoned from UPS invoices and distance.</p>
        )}
        {chart?.refreshResult && (
          <p className="text-sm text-gray-700">
            {chart.refreshedAt ? `Last refreshed from USPS ${day(chart.refreshedAt)}` : "Never refreshed from USPS"}
            {chart.refreshResult.attemptedAt !== chart.refreshedAt ? ` · last attempt ${day(chart.refreshResult.attemptedAt)}` : ""}: {refreshSummary(chart.refreshResult)}.
          </p>
        )}
        {chart?.stale && <Alert variant="warning">This chart is over a year old. Press Refresh from USPS to bring our warehouses&apos; zones up to date.</Alert>}
        <div className="flex items-center gap-1">
          <Button type="button" onClick={refresh} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} {busy ? "Refreshing…" : "Refresh from USPS"}
          </Button>
          <InfoTip label="Refresh from USPS" className="ml-0">
            {H.zoneRefreshNow}
          </InfoTip>
        </div>
        {msg && <Alert variant={msg.type}>{msg.text}</Alert>}
        <div className="space-y-4 border-t border-gray-200 pt-4">
          <label className="flex items-center gap-3 text-sm text-gray-700">
            <Switch checked={schedule.enabled} onCheckedChange={(v) => set({ enabled: v })} />
            Refresh automatically
            <InfoTip label="Refresh automatically" className="-ml-2">
              {H.autoZone}
            </InfoTip>
          </label>
          <div className="grid max-w-3xl gap-4 sm:grid-cols-3">
            <div>
              <Label>
                Frequency<InfoTip label="Frequency">{H.zoneFrequency}</InfoTip>
              </Label>
              <Select value={schedule.frequency} onValueChange={(v) => set({ frequency: v as ZoneRefreshSettings["frequency"] })} disabled={!schedule.enabled}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="monthly">Monthly</SelectItem>
                  <SelectItem value="weekly">Weekly</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {schedule.frequency === "weekly" ? (
              <div>
                <Label>
                  Day<InfoTip label="Day">{H.day}</InfoTip>
                </Label>
                <Select value={String(schedule.weekday)} onValueChange={(v) => set({ weekday: Number(v) })} disabled={!schedule.enabled}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {WEEKDAYS.map((d, i) => (
                      <SelectItem key={d} value={String(i)}>
                        {d}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div>
                <Label>
                  Day of the month<InfoTip label="Day of the month">{H.monthday}</InfoTip>
                </Label>
                <Select value={String(schedule.monthday)} onValueChange={(v) => set({ monthday: Number(v) })} disabled={!schedule.enabled}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: 28 }, (_, i) => (
                      <SelectItem key={i + 1} value={String(i + 1)}>
                        {ordinal(i + 1)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div>
              <Label>
                Start at<InfoTip label="Start at">{H.startAt}</InfoTip>
              </Label>
              <Select value={String(schedule.hour)} onValueChange={(v) => set({ hour: Number(v) })} disabled={!schedule.enabled}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: 24 }, (_, h) => (
                    <SelectItem key={h} value={String(h)}>
                      {hourLabel(h)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>
                Time zone<InfoTip label="Time zone">{H.timezone}</InfoTip>
              </Label>
              <Select value={schedule.timezone} onValueChange={(v) => set({ timezone: v })} disabled={!schedule.enabled}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TIMEZONES.map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="text-xs text-gray-500">Save settings to apply the schedule. After a refresh that changes zones, process the cost report again (or import it from Mango) to re-zone its USPS labels.</p>
        </div>
      </CardContent>
    </Card>
  );
}
