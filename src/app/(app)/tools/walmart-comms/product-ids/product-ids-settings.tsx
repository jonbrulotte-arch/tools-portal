"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Pencil, Plug, Plus, Save, Trash2 } from "lucide-react";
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
import type { PublicProductIdStore } from "@/lib/walmart-comms/product-ids/stores";

const API = "/api/tools/walmart-comms/product-ids";
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const NONE = "__none";
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;
type StoreForm = { id?: string; name: string; shopDomain: string; prefix: string; authType: "ACCESS_TOKEN" | "CLIENT_CREDENTIALS"; accessToken: string; clientId: string; clientSecret: string; apiVersion: string; enabled: boolean; hasAccessToken?: boolean; hasClientSecret?: boolean };
type TestResult = { ok: boolean; shopName: string; missingScopes: string[]; sample: { title: string; id: string; variants: number } | null; error: string | null };

const numericId = (gid: string) => gid.slice(gid.lastIndexOf("/") + 1);

export function ProductIdSettings({ initial, stores, keyUsers, defaultApiVersion }: { initial: ProductIdSyncSettings; stores: PublicProductIdStore[]; keyUsers: { id: string; name: string; email: string }[]; defaultApiVersion: string }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState<StoreForm | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult | { error: string }>>({});
  const [liveConfirm, setLiveConfirm] = useState<PublicProductIdStore | null>(null);
  const [removing, setRemoving] = useState<PublicProductIdStore | null>(null);
  const setSalsify = (patch: Partial<ProductIdSyncSettings["salsify"]>) => setS({ ...s, salsify: { ...s.salsify, ...patch } });
  const setSchedule = (patch: Partial<ProductIdSyncSettings["schedule"]>) => setS({ ...s, schedule: { ...s.schedule, ...patch } });
  const next = nextRun(s.schedule, new Date());

  async function call(key: string, fn: () => Promise<string | void>) {
    setBusy(key);
    setNotice(null);
    try {
      const ok = await fn();
      if (ok) setNotice({ type: "success", text: ok });
      router.refresh();
      return true;
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
      return false;
    } finally {
      setBusy(null);
    }
  }

  const saveSettings = () => call("settings", async () => (await apiFetch(`${API}/settings`, { method: "PATCH", json: s }), "Settings saved."));
  const patchStore = (st: PublicProductIdStore, patch: Record<string, unknown>, ok: string) => call(`patch-${st.id}`, async () => (await apiFetch(`${API}/stores/${st.id}`, { method: "PATCH", json: patch }), ok));

  async function saveStore() {
    if (!form) return;
    setBusy("form");
    setFormError(null);
    const body = {
      name: form.name,
      prefix: form.prefix,
      authType: form.authType,
      apiVersion: form.apiVersion,
      enabled: form.enabled,
      ...(form.accessToken ? { accessToken: form.accessToken } : {}),
      ...(form.clientId ? { clientId: form.clientId } : {}),
      ...(form.clientSecret ? { clientSecret: form.clientSecret } : {}),
    };
    try {
      if (form.id) await apiFetch(`${API}/stores/${form.id}`, { method: "PATCH", json: body });
      else await apiFetch(`${API}/stores`, { method: "POST", json: { ...body, shopDomain: form.shopDomain } });
      setForm(null);
      setNotice({ type: "success", text: form.id ? "Store saved." : "Store added, in preview. Test it, then run a preview above and check the records it would write." });
      router.refresh();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function test(st: PublicProductIdStore) {
    setBusy(`test-${st.id}`);
    try {
      const r = await apiFetch<TestResult>(`${API}/stores/${st.id}/test`, { method: "POST" });
      setTests((t) => ({ ...t, [st.id]: r }));
    } catch (err) {
      setTests((t) => ({ ...t, [st.id]: { error: (err as Error).message } }));
    } finally {
      setBusy(null);
    }
  }

  const blank: StoreForm = { name: "", shopDomain: "", prefix: "", authType: "CLIENT_CREDENTIALS", accessToken: "", clientId: "", clientSecret: "", apiVersion: defaultApiVersion, enabled: true };
  const edit = (st: PublicProductIdStore): StoreForm => ({ id: st.id, name: st.name, shopDomain: st.shopDomain, prefix: st.prefix, authType: st.authType, accessToken: "", clientId: st.clientId ?? "", clientSecret: "", apiVersion: st.apiVersion, enabled: st.enabled, hasAccessToken: st.hasAccessToken, hasClientSecret: st.hasClientSecret });
  const editing = form?.id ? stores.find((x) => x.id === form.id) : null;

  return (
    <>
      {notice && <Alert variant={notice.type}>{notice.text}</Alert>}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="max-w-3xl">
            <CardTitle>Shopify stores</CardTitle>
            <CardDescription>
              Product ID Sync&apos;s own connections (separate from other tools). Each store&apos;s Shopify app needs the <code>read_products</code> scope. The prefix goes before the ID in Salsify, e.g. <code>SpyderProducts.com|8123456789</code>. A new store starts in preview: nothing is written to Salsify until you switch it to Live.
            </CardDescription>
          </div>
          <Button
            onClick={() => {
              setFormError(null);
              setForm(blank);
            }}
          >
            <Plus className="h-4 w-4" /> Add store
          </Button>
        </CardHeader>
        <CardContent>
          <TableWrap>
            <thead>
              <tr>
                <Th>Store</Th>
                <Th>Prefix</Th>
                <Th>Mode</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {!stores.length && <EmptyRow colSpan={4}>No store yet.</EmptyRow>}
              {stores.map((st) => {
                const t = tests[st.id];
                return (
                  <Tr key={st.id}>
                    <Td>
                      <div className="font-medium">
                        {st.name} {!st.enabled && <Badge variant="secondary">Off</Badge>}
                      </div>
                      <div className="text-xs text-gray-500">
                        {st.shopDomain} · {st.authType === "ACCESS_TOKEN" ? "Admin API token" : "Client credentials"} · API {st.apiVersion}
                      </div>
                      {t && "shopName" in t && (
                        <div className={`mt-1 text-xs ${t.ok ? "text-green-700" : "text-red-700"}`}>
                          {t.ok
                            ? `Connected to ${t.shopName}${t.sample ? `: read “${t.sample.title}” (product ${numericId(t.sample.id)}, ${t.sample.variants} variant${t.sample.variants === 1 ? "" : "s"})` : ""}.`
                            : `${t.shopName}: ${t.missingScopes.length ? `missing scope ${t.missingScopes.join(", ")}. ` : ""}${t.error ?? ""}`}
                        </div>
                      )}
                      {t && !("shopName" in t) && <div className="mt-1 text-xs text-red-700">{t.error}</div>}
                    </Td>
                    <Td className="font-mono text-sm">{st.prefix}|…</Td>
                    <Td>
                      <div className="flex items-center gap-2">
                        <Switch checked={st.mode === "LIVE"} disabled={busy === `patch-${st.id}`} onCheckedChange={(v) => (v ? setLiveConfirm(st) : void patchStore(st, { mode: "PREVIEW" }, `${st.name} is back in preview.`))} aria-label="Live" />
                        {st.mode === "LIVE" ? <Badge variant="success">Live</Badge> : <Badge variant="warning">Preview</Badge>}
                      </div>
                    </Td>
                    <Td className="whitespace-nowrap text-right">
                      <Button size="sm" variant="outline" onClick={() => test(st)} disabled={!!busy}>
                        {busy === `test-${st.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plug className="h-4 w-4" />} Test
                      </Button>
                      <RowAction
                        onClick={() => {
                          setFormError(null);
                          setForm(edit(st));
                        }}
                        aria-label="Edit"
                      >
                        <Pencil className="h-4 w-4" />
                      </RowAction>
                      <RowAction danger onClick={() => setRemoving(st)} aria-label="Remove">
                        <Trash2 className="h-4 w-4" />
                      </RowAction>
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </TableWrap>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Salsify and schedule</CardTitle>
          <CardDescription>
            Where the IDs go. The property must hold several values (one per store); a sync replaces only its own store&apos;s value. A person&apos;s own Salsify key (My Profile) is used when they start a sync; scheduled syncs use the key chosen here.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid max-w-4xl gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <Label>Organization ID</Label>
              <Input value={s.salsify.orgId} onChange={(e) => setSalsify({ orgId: e.target.value })} placeholder="s-00000000-…" />
            </div>
            <div>
              <Label>Property for the IDs</Label>
              <Input value={s.salsify.property} onChange={(e) => setSalsify({ property: e.target.value })} />
            </div>
            <div>
              <Label>Key for scheduled syncs</Label>
              <Select value={s.salsify.keyUserId ?? NONE} onValueChange={(v) => setSalsify({ keyUserId: v === NONE ? null : v })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Nobody chosen</SelectItem>
                  {keyUsers.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.name} ({u.email})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Parent ID property</Label>
              <Input value={s.salsify.parentIdProperty} onChange={(e) => setSalsify({ parentIdProperty: e.target.value })} />
              <p className="mt-1 text-xs text-gray-500">A SKU with a Parent ID is a variant. Blank: only Shopify&apos;s variants count, and parent records aren&apos;t written.</p>
            </div>
            <div>
              <Label>Parent record suffix</Label>
              <Input value={s.salsify.parentSuffix} onChange={(e) => setSalsify({ parentSuffix: e.target.value })} />
              <p className="mt-1 text-xs text-gray-500">The parent record is the Parent ID plus this, e.g. IMPC3AM-70{s.salsify.parentSuffix}.</p>
            </div>
          </div>

          <div className="space-y-3">
            <label className="flex items-center gap-3 text-sm text-gray-700">
              <Switch checked={s.schedule.enabled} onCheckedChange={(v) => setSchedule({ enabled: v })} /> Sync every store that&apos;s on, on a schedule (each in its own mode)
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

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{form?.id ? `Edit ${form.name}` : "Add a store"}</DialogTitle>
            <DialogDescription>Credentials are stored encrypted and never shown again; leave a secret blank to keep the saved one.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="space-y-3">
              {formError && <Alert>{formError}</Alert>}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label>Name</Label>
                  <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Spyder Products" />
                </div>
                <div>
                  <Label>Prefix in Salsify</Label>
                  <Input value={form.prefix} onChange={(e) => setForm({ ...form, prefix: e.target.value })} placeholder="e.g. SpyderProducts.com" />
                </div>
              </div>
              {editing && form.prefix.trim() && form.prefix.trim() !== editing.prefix && <Alert variant="warning">Changing the prefix makes the next sync write the new value to every record; the old prefix&apos;s values stay in Salsify.</Alert>}
              <div>
                <Label>Shop domain</Label>
                <Input value={form.shopDomain} onChange={(e) => setForm({ ...form, shopDomain: e.target.value })} placeholder="your-store.myshopify.com" disabled={!!form.id} />
              </div>
              <div>
                <Label>Authentication</Label>
                <Select value={form.authType} onValueChange={(v) => setForm({ ...form, authType: v as StoreForm["authType"] })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="CLIENT_CREDENTIALS">Client ID and secret (Dev Dashboard app)</SelectItem>
                    <SelectItem value="ACCESS_TOKEN">Admin API access token (custom app)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {form.authType === "ACCESS_TOKEN" ? (
                <div>
                  <Label>Admin API access token</Label>
                  <Input type="password" autoComplete="off" value={form.accessToken} onChange={(e) => setForm({ ...form, accessToken: e.target.value })} placeholder={form.hasAccessToken ? "Saved (type to replace)" : "shpat_…"} />
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label>Client ID</Label>
                    <Input value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} />
                  </div>
                  <div>
                    <Label>Client secret</Label>
                    <Input type="password" autoComplete="off" value={form.clientSecret} onChange={(e) => setForm({ ...form, clientSecret: e.target.value })} placeholder={form.hasClientSecret ? "Saved (type to replace)" : ""} />
                  </div>
                </div>
              )}
              <div>
                <Label>API version</Label>
                <Input value={form.apiVersion} onChange={(e) => setForm({ ...form, apiVersion: e.target.value })} className="max-w-40" />
              </div>
              <label className="flex items-center gap-3 text-sm text-gray-700">
                <Switch checked={form.enabled} onCheckedChange={(v) => setForm({ ...form, enabled: v })} /> Turned on (included in scheduled syncs)
              </label>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button onClick={saveStore} disabled={busy === "form" || !form?.name || !form?.shopDomain || !form?.prefix.trim()}>
              {busy === "form" && <Loader2 className="h-4 w-4 animate-spin" />} {form?.id ? "Save" : "Add store"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!liveConfirm} onOpenChange={(o) => !o && setLiveConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Switch {liveConfirm?.name} to Live?</DialogTitle>
            <DialogDescription>
              From its next sync, the tool writes <code>{liveConfirm?.prefix}|ID</code> values to Salsify&apos;s {s.salsify.property} property, replacing only this store&apos;s value on each record. Check a preview&apos;s records first.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLiveConfirm(null)}>
              Stay in preview
            </Button>
            <Button
              disabled={!!busy}
              onClick={async () => {
                if (liveConfirm && (await patchStore(liveConfirm, { mode: "LIVE", confirmLive: true }, `${liveConfirm.name} is live.`))) setLiveConfirm(null);
              }}
            >
              Switch to Live
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.name}?</DialogTitle>
            <DialogDescription>Only a store that hasn&apos;t written to Salsify can be removed; otherwise turn it off so its log is kept. Values already in Salsify stay there.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!!busy}
              onClick={async () => {
                const st = removing;
                if (!st) return;
                await call(`remove-${st.id}`, async () => (await apiFetch(`${API}/stores/${st.id}`, { method: "DELETE" }), `${st.name} removed.`));
                setRemoving(null);
              }}
            >
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
