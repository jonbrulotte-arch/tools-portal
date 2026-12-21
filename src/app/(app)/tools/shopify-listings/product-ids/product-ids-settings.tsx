"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Pencil, Save } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyRow, RowAction, TableWrap, Td, Th, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";
import { hourLabel, nextRun, TIMEZONES } from "@/lib/timezone";
import type { ProductIdSyncSettings } from "@/lib/settings";

const API = "/api/tools/shopify-listings";
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;
type Store = { id: string; name: string; shopDomain: string; idPrefix: string | null; idSyncEnabled: boolean; idSyncMode: "PREVIEW" | "LIVE" };
type ListingSalsify = { orgId: string; keyUser: string | null; parentIdProperty: string; parentSuffix: string };

/** Product ID Sync's settings: each Listing Manager store's prefix, on/off and mode; the Salsify property and schedule. */
export function ProductIdSettings({ initial, stores, salsify }: { initial: ProductIdSyncSettings; stores: Store[]; salsify: ListingSalsify }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [prefixEdit, setPrefixEdit] = useState<{ store: Store; value: string; error: string | null } | null>(null);
  const [liveConfirm, setLiveConfirm] = useState<Store | null>(null);
  const setSchedule = (patch: Partial<ProductIdSyncSettings["schedule"]>) => setS({ ...s, schedule: { ...s.schedule, ...patch } });
  const next = nextRun(s.schedule, new Date());

  async function patchStore(st: Store, patch: Record<string, unknown>, ok: string) {
    setBusy(`patch-${st.id}`);
    setNotice(null);
    try {
      await apiFetch(`${API}/stores/${st.id}`, { method: "PATCH", json: patch });
      setNotice({ type: "success", text: ok });
      router.refresh();
      return true;
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function savePrefix() {
    if (!prefixEdit) return;
    const value = prefixEdit.value.trim();
    setBusy("prefix");
    try {
      await apiFetch(`${API}/stores/${prefixEdit.store.id}`, { method: "PATCH", json: { idPrefix: value || null } });
      setNotice({ type: "success", text: value ? `${prefixEdit.store.name}'s prefix is ${value}.` : `${prefixEdit.store.name} no longer has a prefix; its sync is off.` });
      setPrefixEdit(null);
      router.refresh();
    } catch (err) {
      setPrefixEdit({ ...prefixEdit, error: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function saveSettings() {
    setBusy("settings");
    setNotice(null);
    try {
      await apiFetch(`${API}/product-ids/settings`, { method: "PATCH", json: s });
      setNotice({ type: "success", text: "Settings saved." });
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const prefixChanging = prefixEdit && prefixEdit.store.idPrefix && prefixEdit.value.trim() !== prefixEdit.store.idPrefix;

  return (
    <>
      {notice && <Alert variant={notice.type}>{notice.text}</Alert>}

      <Card>
        <CardHeader>
          <CardTitle>Stores</CardTitle>
          <CardDescription>
            The Listing Manager&apos;s stores (add or edit their connection in <Link href="/tools/shopify-listings/settings" className="text-blue-600 hover:underline">Settings → Stores</Link>). Give a store a prefix and turn its sync on; the prefix goes before the ID in Salsify, e.g. <code>SpyderProducts.com|8123456789</code>. Product ID Sync has its own Preview / Live, separate from the store&apos;s listing runs, and only reads products.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TableWrap>
            <thead>
              <tr>
                <Th>Store</Th>
                <Th>Prefix</Th>
                <Th>Sync</Th>
                <Th>Mode</Th>
              </tr>
            </thead>
            <tbody>
              {!stores.length && <EmptyRow colSpan={4}>No store yet: add one in Settings → Stores.</EmptyRow>}
              {stores.map((st) => (
                <Tr key={st.id}>
                  <Td>
                    <div className="font-medium">{st.name}</div>
                    <div className="text-xs text-gray-500">{st.shopDomain}</div>
                  </Td>
                  <Td className="whitespace-nowrap">
                    {st.idPrefix ? <span className="font-mono text-sm">{st.idPrefix}|…</span> : <span className="text-sm text-gray-500">None</span>}
                    <RowAction onClick={() => setPrefixEdit({ store: st, value: st.idPrefix ?? "", error: null })} aria-label="Edit prefix" disabled={!!busy}>
                      <Pencil className="h-4 w-4" />
                    </RowAction>
                  </Td>
                  <Td>
                    <Switch
                      checked={st.idSyncEnabled}
                      disabled={!st.idPrefix || busy === `patch-${st.id}`}
                      onCheckedChange={(v) => void patchStore(st, { idSyncEnabled: v }, `Product ID Sync is ${v ? "on" : "off"} for ${st.name}.`)}
                      aria-label="Sync on"
                      title={st.idPrefix ? undefined : "Set a prefix first"}
                    />
                  </Td>
                  <Td>
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={st.idSyncMode === "LIVE"}
                        disabled={!st.idPrefix || busy === `patch-${st.id}`}
                        onCheckedChange={(v) => (v ? setLiveConfirm(st) : void patchStore(st, { idSyncMode: "PREVIEW" }, `Product ID Sync is back in preview for ${st.name}.`))}
                        aria-label="Live"
                      />
                      {st.idSyncMode === "LIVE" ? <Badge variant="success">Live</Badge> : <Badge variant="warning">Preview</Badge>}
                    </div>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </TableWrap>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Salsify property and schedule</CardTitle>
          <CardDescription>
            The property must hold several values (one per store); a sync replaces only its own store&apos;s value. The organization, the key scheduled syncs use and the Parent ID settings are the Listing Manager&apos;s (
            <Link href="/tools/shopify-listings/settings" className="text-blue-600 hover:underline">
              Settings → Salsify
            </Link>
            ): organization {salsify.orgId || <span className="text-amber-700">not set</span>}, key {salsify.keyUser ?? <span className="text-amber-700">nobody chosen</span>}, parent record = {salsify.parentIdProperty || "(no Parent ID property)"} + &ldquo;{salsify.parentSuffix}&rdquo;.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="max-w-sm">
            <Label>Property for the IDs</Label>
            <Input value={s.property} onChange={(e) => setS({ ...s, property: e.target.value })} />
          </div>

          <div className="space-y-3">
            <label className="flex items-center gap-3 text-sm text-gray-700">
              <Switch checked={s.schedule.enabled} onCheckedChange={(v) => setSchedule({ enabled: v })} /> Sync every store with the sync on, on a schedule (each in its own mode)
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
            {next && <p className="text-xs text-gray-500">Next sync {formatDateTime(next.toISOString())} (your time), once saved.</p>}
          </div>

          <Button onClick={saveSettings} disabled={!!busy}>
            {busy === "settings" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save
          </Button>
        </CardContent>
      </Card>

      <Dialog open={!!prefixEdit} onOpenChange={(o) => !o && setPrefixEdit(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{prefixEdit?.store.name}: ID prefix</DialogTitle>
            <DialogDescription>Written before each ID in Salsify. Blank removes it and turns the store&apos;s sync off.</DialogDescription>
          </DialogHeader>
          {prefixEdit && (
            <div className="space-y-3">
              {prefixEdit.error && <Alert>{prefixEdit.error}</Alert>}
              <div>
                <Label>Prefix</Label>
                <Input value={prefixEdit.value} onChange={(e) => setPrefixEdit({ ...prefixEdit, value: e.target.value })} placeholder="e.g. SpyderProducts.com" />
              </div>
              {prefixChanging && <Alert variant="warning">The next sync writes the new value to every record; values with the old prefix stay in Salsify.</Alert>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPrefixEdit(null)}>
              Cancel
            </Button>
            <Button onClick={savePrefix} disabled={busy === "prefix"}>
              {busy === "prefix" && <Loader2 className="h-4 w-4 animate-spin" />} Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!liveConfirm} onOpenChange={(o) => !o && setLiveConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Switch Product ID Sync to Live for {liveConfirm?.name}?</DialogTitle>
            <DialogDescription>
              From its next sync, <code>{liveConfirm?.idPrefix}|ID</code> values are written to Salsify&apos;s {s.property} property, replacing only this store&apos;s value on each record. The store&apos;s listing runs aren&apos;t affected. Check a preview&apos;s records first.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLiveConfirm(null)}>
              Stay in preview
            </Button>
            <Button
              disabled={!!busy}
              onClick={async () => {
                if (liveConfirm && (await patchStore(liveConfirm, { idSyncMode: "LIVE", confirmIdLive: true }, `Product ID Sync is live for ${liveConfirm.name}.`))) setLiveConfirm(null);
              }}
            >
              Switch to Live
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
