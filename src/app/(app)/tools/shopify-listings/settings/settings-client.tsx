"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Mail, Pencil, Plug, Plus, Radio, Save, Trash2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyRow, RowAction, TableWrap, Td, Th, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";
import { hourLabel, nextRun, TIMEZONES } from "@/lib/timezone";
import type { JobSchedule, ShopifyListingsSettings } from "@/lib/settings";
import type { PublicListingStore } from "@/lib/shopify-listings/stores";

const API = "/api/tools/shopify-listings";
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const NONE = "__none";
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;
type Channel = { id: string; name: string };

function Schedule({ value, onChange }: { value: JobSchedule; onChange: (v: JobSchedule) => void }) {
  const next = nextRun(value, new Date());
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-3 text-sm text-gray-700">
        <Switch checked={value.enabled} onCheckedChange={(v) => onChange({ ...value, enabled: v })} /> Check every enabled store on a schedule
      </label>
      <div className="grid max-w-3xl gap-4 sm:grid-cols-4">
        <div>
          <Label>Frequency</Label>
          <Select value={value.frequency} onValueChange={(v) => onChange({ ...value, frequency: v as JobSchedule["frequency"] })} disabled={!value.enabled}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="daily">Daily</SelectItem>
              <SelectItem value="weekly">Weekly</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {value.frequency === "weekly" && (
          <div>
            <Label>Day</Label>
            <Select value={String(value.weekday)} onValueChange={(v) => onChange({ ...value, weekday: Number(v) })} disabled={!value.enabled}>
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
          <Select value={String(value.hour)} onValueChange={(v) => onChange({ ...value, hour: Number(v) })} disabled={!value.enabled}>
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
          <Select value={value.timezone} onValueChange={(v) => onChange({ ...value, timezone: v })} disabled={!value.enabled}>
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
      {next && <p className="text-xs text-gray-500">Next run {formatDateTime(next.toISOString())} (your time), once saved.</p>}
    </div>
  );
}

type StoreForm = { id?: string; name: string; shopDomain: string; authType: "ACCESS_TOKEN" | "CLIENT_CREDENTIALS"; accessToken: string; clientId: string; clientSecret: string; apiVersion: string; enabled: boolean; maxDeletesPerRun: number; hasAccessToken?: boolean; hasClientSecret?: boolean };

type TestResult = { ok: boolean; shopName: string; missingScopes: string[]; channels: Channel[]; sample: { title: string; status: string } | null; error: string | null };

/** "a@x.com, b@x.com" as a list. */
const splitEmails = (t: string) => t.split(/[,;\s]+/).map((e) => e.trim()).filter(Boolean);

export function SettingsClient({ initial, stores, keyUsers, defaultApiVersion, emailConfigured }: { initial: ShopifyListingsSettings; stores: PublicListingStore[]; keyUsers: { id: string; name: string; email: string }[]; defaultApiVersion: string; emailConfigured: boolean }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [form, setForm] = useState<StoreForm | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult | { error: string }>>({});
  const [channelEdit, setChannelEdit] = useState<{ store: PublicListingStore; all: Channel[]; picked: Set<string>; defaults: string[] } | null>(null);
  const [liveConfirm, setLiveConfirm] = useState<PublicListingStore | null>(null);
  const [removing, setRemoving] = useState<PublicListingStore | null>(null);
  const [toText, setToText] = useState(initial.notify.to.join(", "));

  async function saveSettings() {
    setSaving(true);
    setNotice(null);
    try {
      await apiFetch(`${API}/settings`, { method: "PATCH", json: { ...s, notify: { ...s.notify, to: splitEmails(toText) } } });
      setNotice({ type: "success", text: "Settings saved." });
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  }

  async function sendTest(kind: "held" | "zeroPrice") {
    setBusy(`notify-test-${kind}`);
    setNotice(null);
    const to = splitEmails(toText);
    try {
      await apiFetch(`${API}/notify-test`, { method: "POST", json: { kind, to, replyTo: s.notify.replyTo } });
      setNotice({ type: "success", text: `Test email sent to ${to.join(", ")}.` });
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function saveStore() {
    if (!form) return;
    setBusy("form");
    setFormError(null);
    const body = {
      name: form.name,
      authType: form.authType,
      apiVersion: form.apiVersion,
      enabled: form.enabled,
      maxDeletesPerRun: form.maxDeletesPerRun,
      ...(form.accessToken ? { accessToken: form.accessToken } : {}),
      ...(form.clientId ? { clientId: form.clientId } : {}),
      ...(form.clientSecret ? { clientSecret: form.clientSecret } : {}),
    };
    try {
      const r = form.id
        ? await apiFetch<{ note?: string | null }>(`${API}/stores/${form.id}`, { method: "PATCH", json: body })
        : await apiFetch<{ note?: string | null }>(`${API}/stores`, { method: "POST", json: { ...body, shopDomain: form.shopDomain } });
      setForm(null);
      setNotice(r.note ? { type: "warning", text: r.note } : { type: "success", text: form.id ? "Store saved." : "Store added, in preview. Test it, check its sales channels, then run a preview from the Overview." });
      router.refresh();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function patchStore(st: PublicListingStore, patch: Record<string, unknown>, ok: string) {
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

  async function test(st: PublicListingStore) {
    setBusy(`test-${st.id}`);
    try {
      setTests((t) => ({ ...t, [st.id]: { error: "" } }));
      const r = await apiFetch<TestResult>(`${API}/stores/${st.id}/test`, { method: "POST" });
      setTests((t) => ({ ...t, [st.id]: r }));
    } catch (err) {
      setTests((t) => ({ ...t, [st.id]: { error: (err as Error).message } }));
    } finally {
      setBusy(null);
    }
  }

  async function openChannels(st: PublicListingStore) {
    setBusy(`channels-${st.id}`);
    setNotice(null);
    try {
      const r = await apiFetch<{ channels: Channel[]; defaults: string[] }>(`${API}/stores/${st.id}/channels`);
      setChannelEdit({ store: st, all: r.channels, picked: new Set(st.channelIds.length ? st.channelIds : r.defaults), defaults: r.defaults });
      router.refresh(); // the saved channels' names may have been refreshed
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function remove(st: PublicListingStore) {
    setBusy(`remove-${st.id}`);
    try {
      await apiFetch(`${API}/stores/${st.id}`, { method: "DELETE" });
      setRemoving(null);
      setNotice({ type: "success", text: `${st.name} removed.` });
      router.refresh();
    } catch (err) {
      setRemoving(null);
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const blank: StoreForm = { name: "", shopDomain: "", authType: "CLIENT_CREDENTIALS", accessToken: "", clientId: "", clientSecret: "", apiVersion: defaultApiVersion, enabled: true, maxDeletesPerRun: 25 };
  const edit = (st: PublicListingStore): StoreForm => ({ id: st.id, name: st.name, shopDomain: st.shopDomain, authType: st.authType, accessToken: "", clientId: st.clientId ?? "", clientSecret: "", apiVersion: st.apiVersion, enabled: st.enabled, maxDeletesPerRun: st.maxDeletesPerRun, hasAccessToken: st.hasAccessToken, hasClientSecret: st.hasClientSecret });

  return (
    <div className="space-y-6">
      {notice && <Alert variant={notice.type}>{notice.text}</Alert>}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Stores</CardTitle>
            <CardDescription>
              This tool&apos;s own connections (separate from other tools). Each store&apos;s Shopify app needs the <code>read_products</code>, <code>write_products</code>, <code>read_publications</code> and <code>write_publications</code> scopes. A new store starts in preview: nothing is changed until you switch it to Live.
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
        <CardContent className="space-y-3">
          <TableWrap>
            <thead>
              <tr>
                <Th>Store</Th>
                <Th>Mode</Th>
                <Th>Sales channels to add</Th>
                <Th>Deletions per run</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {!stores.length && <EmptyRow colSpan={5}>No store yet.</EmptyRow>}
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
                          {t.ok ? `Connected to ${t.shopName}: scopes OK, ${t.channels.length} sales channels${t.sample ? `, read “${t.sample.title}”` : ""}.` : `${t.shopName}: ${t.missingScopes.length ? `missing scopes ${t.missingScopes.join(", ")}. ` : ""}${t.error ?? ""}`}
                        </div>
                      )}
                      {t && !("shopName" in t) && t.error && <div className="mt-1 text-xs text-red-700">{t.error}</div>}
                    </Td>
                    <Td>
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={st.mode === "LIVE"}
                          disabled={busy === `patch-${st.id}`}
                          onCheckedChange={(v) => (v ? setLiveConfirm(st) : void patchStore(st, { mode: "PREVIEW" }, `${st.name} is back in preview.`))}
                          aria-label="Live"
                        />
                        {st.mode === "LIVE" ? <Badge variant="success">Live</Badge> : <Badge variant="warning">Preview</Badge>}
                      </div>
                    </Td>
                    <Td className="text-sm">
                      {st.channelNames.length ? st.channelNames.join(", ") : <span className="text-amber-700">None chosen</span>}
                      <Button size="sm" variant="link" className="h-auto px-1" onClick={() => openChannels(st)} disabled={!!busy}>
                        {busy === `channels-${st.id}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <Radio className="h-3 w-3" />} Choose
                      </Button>
                    </Td>
                    <Td>{st.maxDeletesPerRun}</Td>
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
          <CardTitle>Schedule</CardTitle>
          <CardDescription>Each enabled store runs in its own mode: stores in preview only record what they would change.</CardDescription>
        </CardHeader>
        <CardContent>
          <Schedule value={s.schedule} onChange={(schedule) => setS({ ...s, schedule })} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Salsify</CardTitle>
          <CardDescription>
            A draft product is deleted only when every one of its SKUs has this value in Salsify. A SKU that isn&apos;t in Salsify, or has no value, keeps its product.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid max-w-4xl gap-4 sm:grid-cols-2">
          <div>
            <Label>Organization ID</Label>
            <Input value={s.salsify.orgId} onChange={(e) => setS({ ...s, salsify: { ...s.salsify, orgId: e.target.value } })} placeholder="s-00000000-0000-…" />
          </div>
          <div>
            <Label>Product list (optional)</Label>
            <Input value={s.salsify.listId} onChange={(e) => setS({ ...s, salsify: { ...s.salsify, listId: e.target.value } })} placeholder="Read in one pass; blank reads each SKU" />
          </div>
          <div>
            <Label>Status property</Label>
            <Input value={s.salsify.property} onChange={(e) => setS({ ...s, salsify: { ...s.salsify, property: e.target.value } })} />
          </div>
          <div>
            <Label>Value meaning discontinued</Label>
            <Input value={s.salsify.discontinuedValue} onChange={(e) => setS({ ...s, salsify: { ...s.salsify, discontinuedValue: e.target.value } })} />
          </div>
          <div className="sm:col-span-2">
            <Label>Whose Salsify key scheduled runs use</Label>
            <Select value={s.salsify.keyUserId ?? NONE} onValueChange={(v) => setS({ ...s, salsify: { ...s.salsify, keyUserId: v === NONE ? null : v } })}>
              <SelectTrigger className="max-w-md">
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
            <p className="mt-1 text-xs text-gray-500">Only people who saved a Salsify key in My Profile are listed. A run someone starts uses their own key when they have one.</p>
          </div>
          <div className="space-y-3 rounded-lg border border-gray-200 p-4 sm:col-span-2">
            <label className="flex items-center gap-3 text-sm text-gray-700">
              <Switch checked={s.salsify.hideOnDelete} onCheckedChange={(v) => setS({ ...s, salsify: { ...s.salsify, hideOnDelete: v } })} /> Before deleting a product, update Salsify so it isn&apos;t published again
            </label>
            {s.salsify.hideOnDelete && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label>Property to set</Label>
                  <Input value={s.salsify.hideProperty} onChange={(e) => setS({ ...s, salsify: { ...s.salsify, hideProperty: e.target.value } })} />
                </div>
                <div>
                  <Label>Value</Label>
                  <Input value={s.salsify.hideValue} onChange={(e) => setS({ ...s, salsify: { ...s.salsify, hideValue: e.target.value } })} />
                </div>
                <div>
                  <Label>Variants&apos; parent ID property</Label>
                  <Input value={s.salsify.parentIdProperty} onChange={(e) => setS({ ...s, salsify: { ...s.salsify, parentIdProperty: e.target.value } })} placeholder="Blank: don't update parent records" />
                </div>
                <div>
                  <Label>Parent record suffix</Label>
                  <Input value={s.salsify.parentSuffix} onChange={(e) => setS({ ...s, salsify: { ...s.salsify, parentSuffix: e.target.value } })} />
                  <p className="mt-1 text-xs text-gray-500">The parent record is the parent ID plus this, e.g. IMPC3AM-70{s.salsify.parentSuffix}.</p>
                </div>
              </div>
            )}
            <p className="text-xs text-gray-500">
              Set on every SKU of the product (a yes/no property is set to no), and on each variant family&apos;s parent record when every variant in the family is discontinued. If Salsify can&apos;t be updated, the product isn&apos;t deleted and the next run tries again. The Salsify key used needs edit rights.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Notifications</CardTitle>
          <CardDescription>Sent with the platform email (Admin → Settings → Email). Live runs only: a preview changes nothing, so it sends nothing.</CardDescription>
        </CardHeader>
        <CardContent className="max-w-4xl space-y-4">
          {!emailConfigured && <Alert variant="warning">Platform email isn&apos;t set up yet, so nothing can be sent. An administrator can set it up in Admin → Settings → Email.</Alert>}
          <label className="flex items-center gap-3 text-sm text-gray-700">
            <Switch checked={s.notify.enabled} onCheckedChange={(v) => setS({ ...s, notify: { ...s.notify, enabled: v } })} /> Email when a live run holds products over its deletion cap
          </label>
          <label className="flex items-center gap-3 text-sm text-gray-700">
            <Switch checked={s.notify.zeroPrice} onCheckedChange={(v) => setS({ ...s, notify: { ...s.notify, zeroPrice: v } })} /> Email when a live run moves active products priced $0.00 to Draft
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label>Send to</Label>
              <Input value={toText} onChange={(e) => setToText(e.target.value)} placeholder="ecommerce@example.com" />
              <p className="mt-1 text-xs text-gray-500">Separate several addresses with commas.</p>
            </div>
            <div>
              <Label>Reply-to</Label>
              <Input value={s.notify.replyTo} onChange={(e) => setS({ ...s, notify: { ...s.notify, replyTo: e.target.value } })} placeholder="Optional" />
              <p className="mt-1 text-xs text-gray-500">Replies to the email go here instead of the platform mailbox.</p>
            </div>
          </div>
          <p className="text-xs text-gray-500">
            The held-products email lists the held products and links to that run&apos;s change report, where they can be reviewed before pressing Delete held on the Overview. The $0.00 email lists each product moved to Draft with a link to
            it in Shopify, and its $0.00 SKUs with links to their Salsify records.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => sendTest("held")} disabled={!!busy || !emailConfigured || splitEmails(toText).length === 0}>
              {busy === "notify-test-held" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />} Test held-products email
            </Button>
            <Button variant="outline" size="sm" onClick={() => sendTest("zeroPrice")} disabled={!!busy || !emailConfigured || splitEmails(toText).length === 0}>
              {busy === "notify-test-zeroPrice" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />} Test $0.00 email
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={saveSettings} disabled={saving}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save settings
        </Button>
      </div>

      {/* add / edit a store */}
      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{form?.id ? `Edit ${form.name}` : "Add a store"}</DialogTitle>
            <DialogDescription>Credentials are stored encrypted and never shown again; leave a secret blank to keep the saved one.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="space-y-3">
              {formError && <Alert>{formError}</Alert>}
              <div>
                <Label>Name</Label>
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. JS Products US" />
              </div>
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
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label>API version</Label>
                  <Input value={form.apiVersion} onChange={(e) => setForm({ ...form, apiVersion: e.target.value })} />
                </div>
                <div>
                  <Label>Most deletions per run</Label>
                  <Input type="number" min={0} max={1000} value={form.maxDeletesPerRun} onChange={(e) => setForm({ ...form, maxDeletesPerRun: Math.max(0, Math.min(1000, Number(e.target.value) || 0)) })} />
                  <p className="mt-1 text-xs text-gray-500">More are held for someone to delete from the Overview.</p>
                </div>
              </div>
              <label className="flex items-center gap-3 text-sm text-gray-700">
                <Switch checked={form.enabled} onCheckedChange={(v) => setForm({ ...form, enabled: v })} /> Turned on (included in scheduled runs)
              </label>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button onClick={saveStore} disabled={busy === "form" || !form?.name || !form?.shopDomain}>
              {busy === "form" && <Loader2 className="h-4 w-4 animate-spin" />} {form?.id ? "Save" : "Add store"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* sales channels */}
      <Dialog open={!!channelEdit} onOpenChange={(o) => !o && setChannelEdit(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sales channels for {channelEdit?.store.name}</DialogTitle>
            <DialogDescription>Active products on no sales channel are added to the channels ticked here.</DialogDescription>
          </DialogHeader>
          {channelEdit && (
            <div className="space-y-2">
              {!channelEdit.all.length && <Alert variant="warning">The store has no sales channels this app can see.</Alert>}
              {channelEdit.all.map((c) => (
                <label key={c.id} className="flex items-center gap-3 rounded-md border border-gray-200 px-3 py-2 text-sm">
                  <Checkbox
                    checked={channelEdit.picked.has(c.id)}
                    onCheckedChange={(v) => {
                      const picked = new Set(channelEdit.picked);
                      if (v) picked.add(c.id);
                      else picked.delete(c.id);
                      setChannelEdit({ ...channelEdit, picked });
                    }}
                  />
                  {c.name}
                  {channelEdit.defaults.includes(c.id) && <span className="text-xs text-gray-400">(usual)</span>}
                </label>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setChannelEdit(null)}>
              Cancel
            </Button>
            <Button
              disabled={!!busy}
              onClick={async () => {
                if (!channelEdit) return;
                const channels = channelEdit.all.filter((c) => channelEdit.picked.has(c.id));
                if (await patchStore(channelEdit.store, { channels }, `Sales channels saved for ${channelEdit.store.name}.`)) setChannelEdit(null);
              }}
            >
              Save channels
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* preview → live */}
      <Dialog open={!!liveConfirm} onOpenChange={(o) => !o && setLiveConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Switch {liveConfirm?.name} to Live?</DialogTitle>
            <DialogDescription>
              From its next run, the tool will add active products on no channel to {liveConfirm?.channelNames.join(", ") || "its channels"}, and permanently delete draft products whose every SKU is discontinued in Salsify (up to {liveConfirm?.maxDeletesPerRun} per run; a copy of each is kept in the log). Check a preview&apos;s planned changes in the Log first.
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

      {/* remove */}
      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.name}?</DialogTitle>
            <DialogDescription>Only a store with nothing in the log can be removed; otherwise turn it off so its log is kept.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={!!busy} onClick={() => removing && remove(removing)}>
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
