"use client";

import { Fragment, useState } from "react";
import { useRouter } from "next/navigation";
import { BellRing, Mail, Plug, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableWrap, Th, Td, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { OrderLookup } from "@/components/walmart-comms/order-lookup";
import { TIMEZONES, hourLabel } from "@/lib/timezone";
import type { SavedHint } from "@/lib/saved-hint";
import { WALMART_EVENT_TYPES, type Delivery, type WalmartEventType } from "@/lib/walmart-comms/types";

type Schedule = { enabled: boolean; intervalMinutes: 5 | 15 | 30 | 60; digestHour: number; dailyHour: number; weeklyDay: number; timezone: string };
type Initial = {
  api: { clientId: SavedHint; hasSecret: boolean };
  graph: { tenantId: SavedHint; clientId: SavedHint; hasSecret: boolean; senderAddress: string; senderName: string };
  schedule: Schedule;
  defaultTo: string[];
  types: Record<WalmartEventType, { delivery: Delivery; to: string[] }>;
  thresholds: { notAckHours: number; buyBoxMinWinRate: number };
  alerts: { enabled: boolean; to: string[] };
  retentionDays: number;
};
type Result = { ok: boolean; text: string } | "busy" | undefined;

const savedPlaceholder = (h: SavedHint, empty = "") => (h.isSet ? `•••••••• saved${h.last4 ? ` (…${h.last4})` : ""}, leave blank to keep` : empty);
const splitEmails = (t: string) => t.split(/[,;\s]+/).map((e) => e.trim()).filter(Boolean);
const DELIVERY: Record<Delivery, string> = { off: "Off", immediate: "At once", digest: "Daily summary" };
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const GROUPS = [...new Set(WALMART_EVENT_TYPES.map((t) => t.group))];

function Field({ id, label, children, hint }: { id?: string; label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-gray-500 mt-1">{hint}</p>}
    </div>
  );
}

function HourSelect({ value, onChange }: { value: number; onChange: (h: number) => void }) {
  return (
    <Select value={String(value)} onValueChange={(v) => onChange(Number(v))}>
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
  );
}

export function WalmartSettingsClient({ initial, userEmail, platformEmail }: { initial: Initial; userEmail: string; platformEmail: boolean }) {
  const router = useRouter();
  const [saved, setSaved] = useState({ apiClientId: initial.api.clientId, hasApiSecret: initial.api.hasSecret, tenantId: initial.graph.tenantId, graphClientId: initial.graph.clientId, hasGraphSecret: initial.graph.hasSecret });
  const [api, setApi] = useState({ clientId: "", clientSecret: "" });
  const [graph, setGraph] = useState({ tenantId: "", clientId: "", clientSecret: "", senderAddress: initial.graph.senderAddress, senderName: initial.graph.senderName });
  const [schedule, setSchedule] = useState(initial.schedule);
  const [defaultTo, setDefaultTo] = useState(initial.defaultTo.join(", "));
  const [types, setTypes] = useState(() => Object.fromEntries(Object.entries(initial.types).map(([k, v]) => [k, { delivery: v.delivery, to: v.to.join(", ") }])) as Record<WalmartEventType, { delivery: Delivery; to: string }>);
  const [thresholds, setThresholds] = useState(initial.thresholds);
  const [alerts, setAlerts] = useState({ enabled: initial.alerts.enabled, to: initial.alerts.to.join(", ") });
  const [retentionDays, setRetentionDays] = useState(initial.retentionDays);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [tests, setTests] = useState<Record<string, Result>>({});
  const ownSender = saved.tenantId.isSet || saved.graphClientId.isSet || saved.hasGraphSecret || !!graph.senderAddress;

  async function save(clearSender = false): Promise<boolean> {
    setBusy(true);
    setMsg(null);
    try {
      await apiFetch("/api/tools/walmart-comms/settings", {
        method: "PATCH",
        json: {
          api: { clientId: api.clientId || undefined, clientSecret: api.clientSecret || undefined },
          graph: clearSender ? { senderAddress: "", senderName: "", clear: true } : { tenantId: graph.tenantId || undefined, clientId: graph.clientId || undefined, clientSecret: graph.clientSecret || undefined, senderAddress: graph.senderAddress, senderName: graph.senderName },
          schedule,
          defaultTo: splitEmails(defaultTo),
          types: Object.fromEntries(Object.entries(types).map(([k, v]) => [k, { delivery: v.delivery, to: splitEmails(v.to) }])),
          thresholds,
          alerts: { enabled: alerts.enabled, to: splitEmails(alerts.to) },
          retentionDays,
        },
      });
      const hint = (typed: string, h: SavedHint): SavedHint => (typed ? { isSet: true, last4: typed.length > 8 ? typed.slice(-4) : null } : h);
      const none: SavedHint = { isSet: false, last4: null };
      setSaved((x) => ({
        apiClientId: hint(api.clientId, x.apiClientId),
        hasApiSecret: x.hasApiSecret || !!api.clientSecret,
        tenantId: clearSender ? none : hint(graph.tenantId, x.tenantId),
        graphClientId: clearSender ? none : hint(graph.clientId, x.graphClientId),
        hasGraphSecret: clearSender ? false : x.hasGraphSecret || !!graph.clientSecret,
      }));
      setApi({ clientId: "", clientSecret: "" });
      setGraph((g) => (clearSender ? { tenantId: "", clientId: "", clientSecret: "", senderAddress: "", senderName: "" } : { ...g, tenantId: "", clientId: "", clientSecret: "" }));
      setMsg({ type: "success", text: clearSender ? "The tool now sends from the platform's email." : "Settings saved." });
      router.refresh();
      return true;
    } catch (err) {
      setMsg({ type: "error", text: (err as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function run(key: string, url: string, json?: unknown, saveFirst = true) {
    if (saveFirst && !(await save())) return;
    setTests((t) => ({ ...t, [key]: "busy" }));
    try {
      const r = await apiFetch<{ message: string }>(url, { method: "POST", json });
      setTests((t) => ({ ...t, [key]: { ok: true, text: r.message } }));
    } catch (err) {
      setTests((t) => ({ ...t, [key]: { ok: false, text: (err as Error).message } }));
    }
  }
  const sample = (type: WalmartEventType) => {
    const to = splitEmails(types[type].to).length ? splitEmails(types[type].to) : splitEmails(defaultTo).length ? splitEmails(defaultTo) : [userEmail];
    return run(`sample-${type}`, "/api/tools/walmart-comms/settings/sample", { type, to }, false);
  };
  const TestResult = ({ r }: { r: Result }) => (r && r !== "busy" ? <Alert variant={r.ok ? "success" : "error"}>{r.text}</Alert> : null);
  const sampleResult = WALMART_EVENT_TYPES.map((t) => tests[`sample-${t.key}`]).find((r) => r && r !== "busy");

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle>Walmart API</CardTitle>
          <CardDescription>
            The Client ID and Client Secret of an API key from Walmart&apos;s Developer Portal (developer.walmart.com, signed in with your Seller Center account), with read access to Orders, Returns, Items, Pricing and Insights. They&apos;re encrypted and never shown again. The tool only reads from Walmart; it never changes orders or listings.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="w-client" label="Client ID">
              <Input id="w-client" type="password" autoComplete="new-password" value={api.clientId} onChange={(e) => setApi({ ...api, clientId: e.target.value })} placeholder={savedPlaceholder(saved.apiClientId, "Client ID")} />
            </Field>
            <Field id="w-secret" label="Client Secret">
              <Input id="w-secret" type="password" autoComplete="new-password" value={api.clientSecret} onChange={(e) => setApi({ ...api, clientSecret: e.target.value })} placeholder={saved.hasApiSecret ? "•••••••• (saved, leave blank to keep)" : "Client Secret"} />
            </Field>
          </div>
          <Button type="button" variant="outline" onClick={() => run("api", "/api/tools/walmart-comms/settings/test-api")} disabled={busy || tests.api === "busy"}>
            <Plug className="h-4 w-4" /> {tests.api === "busy" ? "Connecting…" : "Save & test connection"}
          </Button>
          <TestResult r={tests.api} />
          <OrderLookup />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Email sender</CardTitle>
          <CardDescription>
            An Entra ID app registration with the <span className="font-mono">Mail.Send</span> application permission, and the mailbox the notifications come from.{" "}
            {platformEmail ? "Leave it empty to send from the platform's email (Admin → Settings → Email)." : "The platform's email isn't set up, so this sender is needed."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="g-tenant" label="Tenant (directory) ID">
              <Input id="g-tenant" type="password" autoComplete="new-password" value={graph.tenantId} onChange={(e) => setGraph({ ...graph, tenantId: e.target.value })} placeholder={savedPlaceholder(saved.tenantId, "Directory (tenant) ID")} />
            </Field>
            <Field id="g-client" label="Client (application) ID">
              <Input id="g-client" type="password" autoComplete="new-password" value={graph.clientId} onChange={(e) => setGraph({ ...graph, clientId: e.target.value })} placeholder={savedPlaceholder(saved.graphClientId, "Application (client) ID")} />
            </Field>
            <Field id="g-secret" label="Client secret">
              <Input id="g-secret" type="password" autoComplete="new-password" value={graph.clientSecret} onChange={(e) => setGraph({ ...graph, clientSecret: e.target.value })} placeholder={saved.hasGraphSecret ? "•••••••• (saved, leave blank to keep)" : "Secret value"} />
            </Field>
            <Field id="g-from" label="Send from (mailbox)">
              <Input id="g-from" value={graph.senderAddress} onChange={(e) => setGraph({ ...graph, senderAddress: e.target.value })} placeholder="walmart@jsproducts.com" />
            </Field>
            <Field id="g-name" label="Sender name (optional)">
              <Input id="g-name" value={graph.senderName} onChange={(e) => setGraph({ ...graph, senderName: e.target.value })} placeholder="Walmart notifications" />
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => run("email", "/api/tools/walmart-comms/settings/test-email")} disabled={busy || tests.email === "busy"}>
              <Mail className="h-4 w-4" /> {tests.email === "busy" ? "Sending…" : `Save & send a test to ${userEmail}`}
            </Button>
            {ownSender && platformEmail && (
              <Button type="button" variant="ghost" onClick={() => save(true)} disabled={busy}>
                Use the platform&apos;s email instead
              </Button>
            )}
          </div>
          <TestResult r={tests.email} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Notification types</CardTitle>
          <CardDescription>
            For each type: <strong>At once</strong> emails it after the check that finds it, <strong>Daily summary</strong> collects it into one email a day, <strong>Off</strong> only lists it on the Events tab. Leave a type&apos;s recipients empty to use the default recipients. Send sample emails an example to that type&apos;s recipients.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field id="default-to" label="Default recipients" hint="Separate addresses with commas. Used by every type without its own recipients. Needed before automatic checks are turned on, unless every type that's on has its own recipients.">
            <Input id="default-to" value={defaultTo} onChange={(e) => setDefaultTo(e.target.value)} placeholder="ecommerce@example.com" />
          </Field>
          <TableWrap>
            <thead>
              <tr>
                <Th>Type</Th>
                <Th className="w-44">Email</Th>
                <Th>Recipients</Th>
                <Th className="w-20" />
              </tr>
            </thead>
            <tbody>
              {GROUPS.map((group) => (
                <Fragment key={group}>
                  <tr>
                    <td colSpan={4} className="bg-gray-50 px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500">
                      {group}
                    </td>
                  </tr>
                  {WALMART_EVENT_TYPES.filter((t) => t.group === group).map((t) => (
                    <Tr key={t.key}>
                      <Td className="align-top">
                        <span className="font-medium text-gray-900">{t.label}</span>
                        <span className="block text-xs text-gray-500 max-w-md">{t.description}</span>
                        {t.key === "ORDER_NOT_ACKNOWLEDGED" && (
                          <label className="mt-2 flex items-center gap-2 text-xs text-gray-700">
                            After
                            <Input type="number" min={1} max={96} className="h-8 w-20" value={thresholds.notAckHours} onChange={(e) => setThresholds({ ...thresholds, notAckHours: Number(e.target.value) })} aria-label="Hours before an order counts as not acknowledged" />
                            hours
                          </label>
                        )}
                        {t.key === "BUY_BOX_LOST" && (
                          <label className="mt-2 flex items-center gap-2 text-xs text-gray-700">
                            Below
                            <Input type="number" min={1} max={100} className="h-8 w-20" value={thresholds.buyBoxMinWinRate} onChange={(e) => setThresholds({ ...thresholds, buyBoxMinWinRate: Number(e.target.value) })} aria-label="Buy Box win rate threshold" />% win rate
                          </label>
                        )}
                      </Td>
                      <Td className="align-top">
                        <Select value={types[t.key].delivery} onValueChange={(v) => setTypes({ ...types, [t.key]: { ...types[t.key], delivery: v as Delivery } })}>
                          <SelectTrigger aria-label={`${t.label}: email`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {t.deliveries.map((d) => (
                              <SelectItem key={d} value={d}>
                                {t.key === "PERFORMANCE_WEEKLY" && d === "immediate" ? "Weekly" : DELIVERY[d]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Td>
                      <Td className="align-top">
                        <Input value={types[t.key].to} onChange={(e) => setTypes({ ...types, [t.key]: { ...types[t.key], to: e.target.value } })} placeholder="Default recipients" disabled={types[t.key].delivery === "off"} aria-label={`${t.label}: recipients`} />
                      </Td>
                      <Td className="align-top text-right">
                        <Button type="button" size="sm" variant="ghost" onClick={() => sample(t.key)} disabled={tests[`sample-${t.key}`] === "busy"} title="Send a sample email">
                          <Send className="h-4 w-4" />
                        </Button>
                      </Td>
                    </Tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </TableWrap>
          {sampleResult && <TestResult r={sampleResult} />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Schedule</CardTitle>
          <CardDescription>Orders and returns are checked at the interval below, items hourly, seller performance and the Buy Box once a day. Walmart can&apos;t call this server, so events arrive within one check of happening.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="flex items-center gap-3 text-sm text-gray-700">
            <Switch checked={schedule.enabled} onCheckedChange={(v) => setSchedule({ ...schedule, enabled: v })} />
            Check Walmart automatically
          </label>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Check orders and returns every">
              <Select value={String(schedule.intervalMinutes)} onValueChange={(v) => setSchedule({ ...schedule, intervalMinutes: Number(v) as Schedule["intervalMinutes"] })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[5, 15, 30, 60].map((m) => (
                    <SelectItem key={m} value={String(m)}>
                      {m} minutes
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Send the daily summary at">
              <HourSelect value={schedule.digestHour} onChange={(h) => setSchedule({ ...schedule, digestHour: h })} />
            </Field>
            <Field label="Read performance and Buy Box at">
              <HourSelect value={schedule.dailyHour} onChange={(h) => setSchedule({ ...schedule, dailyHour: h })} />
            </Field>
            <Field label="Weekly scorecard on" hint="Sent with that day's performance check.">
              <Select value={String(schedule.weeklyDay)} onValueChange={(v) => setSchedule({ ...schedule, weeklyDay: Number(v) })}>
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
            </Field>
            <Field label="Time zone">
              <Select value={schedule.timezone} onValueChange={(v) => setSchedule({ ...schedule, timezone: v })}>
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
            </Field>
            <Field id="retention" label="Keep events (days)">
              <Input id="retention" type="number" min={7} max={3650} value={retentionDays} onChange={(e) => setRetentionDays(Number(e.target.value))} />
            </Field>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Failure alerts</CardTitle>
          <CardDescription>
            Emails these addresses when a scheduled check of Walmart (or sending the notifications) starts failing, a reminder once a day while it keeps failing, and a note when it works again. {platformEmail ? "Sent from the platform's email, so they arrive even when the sender above is what's failing." : "Sent from the sender above (the platform's email isn't set up)."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="flex items-center gap-3 text-sm text-gray-700">
            <Switch checked={alerts.enabled} onCheckedChange={(v) => setAlerts({ ...alerts, enabled: v })} />
            Email when a check fails
          </label>
          <Field id="alert-to" label="Send alerts to" hint="Separate addresses with commas.">
            <Input id="alert-to" value={alerts.to} onChange={(e) => setAlerts({ ...alerts, to: e.target.value })} disabled={!alerts.enabled} />
          </Field>
          <Button type="button" variant="outline" onClick={() => run("alert", "/api/tools/walmart-comms/settings/sample", { type: "ALERT", to: splitEmails(alerts.to) }, false)} disabled={tests.alert === "busy" || !splitEmails(alerts.to).length}>
            <BellRing className="h-4 w-4" /> {tests.alert === "busy" ? "Sending…" : "Send test alert"}
          </Button>
          <TestResult r={tests.alert} />
        </CardContent>
      </Card>

      {msg && <Alert variant={msg.type}>{msg.text}</Alert>}
      <div className="flex justify-end">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save settings"}
        </Button>
      </div>
    </form>
  );
}
