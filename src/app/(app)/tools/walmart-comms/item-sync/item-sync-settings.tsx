"use client";

import { useState } from "react";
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
import type { WalmartItemSyncSettings } from "@/lib/settings";

const API = "/api/tools/walmart-comms/item-sync/settings";
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const NONE = "__none";
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;
type KeyUser = { id: string; name: string; email: string };

const PROPERTY_FIELDS: { key: keyof WalmartItemSyncSettings["properties"]; label: string; from: string }[] = [
  { key: "itemId", label: "Item ID property", from: "Item ID" },
  { key: "itemName", label: "Item Name property", from: "Product Name" },
  { key: "status", label: "Status property", from: "Lifecycle Status - Publish Status" },
  { key: "category", label: "Category property", from: "Lagtime Category" },
];

export function ItemSyncSettings({ initial, keyUsers }: { initial: WalmartItemSyncSettings; keyUsers: KeyUser[] }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [liveConfirm, setLiveConfirm] = useState(false);
  const setSchedule = (patch: Partial<WalmartItemSyncSettings["schedule"]>) => setS({ ...s, schedule: { ...s.schedule, ...patch } });
  const next = nextRun(s.schedule, new Date());
  const goingLive = s.mode === "LIVE" && initial.mode !== "LIVE";
  const renamed = PROPERTY_FIELDS.some((f) => s.properties[f.key].trim() !== initial.properties[f.key]) || s.orgId.trim() !== initial.orgId;

  async function save(confirmLive = false) {
    if (goingLive && !confirmLive) {
      setLiveConfirm(true);
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(API, { method: "PATCH", json: { ...s, confirmLive } });
      setNotice({ type: "success", text: goingLive ? "Saved. Runs now write to Salsify." : "Settings saved." });
      setLiveConfirm(false);
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
      setLiveConfirm(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Settings</CardTitle>
          <CardDescription>The Salsify organization and properties Item ID Sync writes to, Preview or Live, and when it runs. Walmart&apos;s API keys are the ones in the tool&apos;s Settings tab.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {notice && <Alert variant={notice.type}>{notice.text}</Alert>}

          <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
            <div>
              <Label>Salsify organization ID</Label>
              <Input value={s.orgId} onChange={(e) => setS({ ...s, orgId: e.target.value })} placeholder="s-00000000-0000-…" />
            </div>
            <div>
              <Label>Salsify key for scheduled runs</Label>
              <Select value={s.keyUserId ?? NONE} onValueChange={(v) => setS({ ...s, keyUserId: v === NONE ? null : v })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Nobody (scheduled runs can&apos;t start)</SelectItem>
                  {keyUsers.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-gray-500">A person who runs it themselves uses their own key from My Profile when they have one.</p>
            </div>
          </div>

          <div className="space-y-2">
            <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
              {PROPERTY_FIELDS.map((f) => (
                <div key={f.key}>
                  <Label>{f.label}</Label>
                  <Input value={s.properties[f.key]} onChange={(e) => setS({ ...s, properties: { ...s.properties, [f.key]: e.target.value } })} />
                  <p className="mt-1 text-xs text-gray-500">From the report&apos;s {f.from}</p>
                </div>
              ))}
            </div>
            {renamed && <Alert variant="info">Changing a property or the organization makes the next run check every product again.</Alert>}
          </div>

          <div className="max-w-[10rem]">
            <Label>Item report version</Label>
            <Input value={s.reportVersion} onChange={(e) => setS({ ...s, reportVersion: e.target.value })} />
            <p className="mt-1 text-xs text-gray-500">Asked for from Walmart (e.g. v6).</p>
          </div>

          <div className="space-y-2">
            <label className="flex items-center gap-3 text-sm text-gray-700">
              <Switch checked={s.mode === "LIVE"} onCheckedChange={(v) => setS({ ...s, mode: v ? "LIVE" : "PREVIEW" })} /> Live: write to Salsify {s.mode === "LIVE" ? <Badge variant="success">Live</Badge> : <Badge variant="warning">Preview</Badge>}
            </label>
            <p className="text-xs text-gray-500">In preview, runs only list what they would write. Check a preview&apos;s products before switching to Live.</p>
          </div>

          <div className="space-y-3">
            <label className="flex items-center gap-3 text-sm text-gray-700">
              <Switch checked={s.schedule.enabled} onCheckedChange={(v) => setSchedule({ enabled: v })} /> Run on a schedule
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
            {next && <p className="text-xs text-gray-500">Next run {formatDateTime(next.toISOString())} (your time), once saved. Walmart then takes 15–45 minutes to produce the report.</p>}
          </div>

          <Button onClick={() => save()} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save
          </Button>
        </CardContent>
      </Card>

      <Dialog open={liveConfirm} onOpenChange={(o) => !o && setLiveConfirm(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Switch Item ID Sync to Live?</DialogTitle>
            <DialogDescription>
              From the next run, Walmart&apos;s values are written to Salsify&apos;s {PROPERTY_FIELDS.map((f) => s.properties[f.key]).join(", ")} properties on every matching product. Check a preview&apos;s products first.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLiveConfirm(false)}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => save(true)}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Switch to Live and save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
