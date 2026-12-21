"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Save } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";
import { hourLabel, nextRun, TIMEZONES } from "@/lib/timezone";
import type { WalmartSkuCleanupSettings } from "@/lib/settings";

const API = "/api/tools/walmart-comms/sku-cleanup/settings";
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;

export function CleanupSettings({ initial, salsifyOrg }: { initial: WalmartSkuCleanupSettings; salsifyOrg: string }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [liveConfirm, setLiveConfirm] = useState(false);
  const setSchedule = (patch: Partial<WalmartSkuCleanupSettings["schedule"]>) => setS({ ...s, schedule: { ...s.schedule, ...patch } });
  const next = nextRun(s.schedule, new Date());
  const goingLive = s.mode === "LIVE" && initial.mode !== "LIVE";

  async function save(confirmLive = false) {
    if (goingLive && !confirmLive) {
      setLiveConfirm(true);
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(API, { method: "PATCH", json: { ...s, confirmLive } });
      setNotice({ type: "success", text: goingLive ? "Saved. Scans now retire what they find (up to the limit)." : "Settings saved." });
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setLiveConfirm(false);
      setBusy(false);
    }
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Settings</CardTitle>
          <CardDescription>
            Which Salsify status means discontinued, Review or Live, and when scans run. The Salsify organization ({salsifyOrg || <span className="text-amber-700">not set</span>}) and key are{" "}
            <Link href="/tools/walmart-comms/item-sync" className="text-blue-600 hover:underline">
              Item ID Sync&apos;s
            </Link>
            .
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {notice && <Alert variant={notice.type}>{notice.text}</Alert>}
          <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
            <div>
              <Label>Salsify property</Label>
              <Input value={s.property} onChange={(e) => setS({ ...s, property: e.target.value })} />
            </div>
            <div>
              <Label>Discontinued value</Label>
              <Input value={s.discontinuedValue} onChange={(e) => setS({ ...s, discontinuedValue: e.target.value })} />
              <p className="mt-1 text-xs text-gray-500">Matched ignoring case.</p>
            </div>
          </div>

          <div className="space-y-2">
            <label className="flex items-center gap-3 text-sm text-gray-700">
              <Switch checked={s.mode === "LIVE"} onCheckedChange={(v) => setS({ ...s, mode: v ? "LIVE" : "REVIEW" })} /> Live: scans retire what they find {s.mode === "LIVE" ? <Badge variant="destructive">Live</Badge> : <Badge variant="warning">Review</Badge>}
            </label>
            <p className="text-xs text-gray-500">In Review, scans only list the discontinued SKUs; a person retires them. Retiring from a run&apos;s list works in either mode.</p>
            <div className="max-w-[12rem]">
              <Label>Live limit per scan</Label>
              <Input type="number" min={1} max={1000} value={s.maxPerRun} onChange={(e) => setS({ ...s, maxPerRun: Number(e.target.value) })} />
            </div>
            <p className="text-xs text-gray-500">A Live scan that finds more retires none and waits for someone to review it (protects against a mistake in Salsify).</p>
          </div>

          <div className="space-y-3">
            <label className="flex items-center gap-3 text-sm text-gray-700">
              <Switch checked={s.schedule.enabled} onCheckedChange={(v) => setSchedule({ enabled: v })} /> Scan on a schedule
            </label>
            <div className="grid max-w-3xl gap-4 sm:grid-cols-4">
              <div>
                <Label>Frequency</Label>
                <Select value={s.schedule.frequency} onValueChange={(v) => setSchedule({ frequency: v as "daily" | "weekly" })} disabled={!s.schedule.enabled}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="daily">Daily</SelectItem>
                    <SelectItem value="weekly">Weekly</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {s.schedule.frequency === "weekly" && (
                <div>
                  <Label>Day</Label>
                  <Select value={String(s.schedule.weekday)} onValueChange={(v) => setSchedule({ weekday: Number(v) })} disabled={!s.schedule.enabled}>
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
              )}
              <div>
                <Label>Time</Label>
                <Select value={String(s.schedule.hour)} onValueChange={(v) => setSchedule({ hour: Number(v) })} disabled={!s.schedule.enabled}>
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
                <Label>Time zone</Label>
                <Select value={s.schedule.timezone} onValueChange={(v) => setSchedule({ timezone: v })} disabled={!s.schedule.enabled}>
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
            {next && <p className="text-xs text-gray-500">Next scan {formatDateTime(next.toISOString())} (your time), once saved.</p>}
          </div>

          <Button onClick={() => save()} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save
          </Button>
        </CardContent>
      </Card>

      <Dialog open={liveConfirm} onOpenChange={(o) => !o && setLiveConfirm(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Switch SKU Clean Up to Live?</DialogTitle>
            <DialogDescription>
              Scans, including scheduled ones, will then retire every active Walmart listing whose Salsify {s.property} is {s.discontinuedValue}, up to {s.maxPerRun} per scan, without asking. Retiring removes the listing from Walmart. Review a few scans first.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLiveConfirm(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => save(true)}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Switch to Live and save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
