"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FlaskConical, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { InfoTip } from "@/components/ui/info-tip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyRow, RowAction, TableWrap, Td, Th, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";
import { hourLabel, nextRun, TIMEZONES } from "@/lib/timezone";
import { HELP } from "@/lib/salsify-tasks/help-text";
import type { SalsifyTasksSettings } from "@/lib/settings";

const API = "/api/tools/salsify-tasks";
const NONE = "__none";
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;
type Schedule = SalsifyTasksSettings["translations"]["schedule"];
type Value = string | string[] | null;
type TestRow = { property: string; locale: string; language: string; action: "translate" | "baseline" | "skip"; reason: "MISSING" | "ENGLISH_CHANGED" | null; source: Value; before: Value; after: Value; error: string | null };
type TestResult = { productId: string; excluded: boolean; status: string | null; languageValue: unknown; languages: string[]; languagesAdded: boolean; unknownLanguages: string[]; rows: TestRow[] };

const ACTION_LABEL: Record<TestRow["action"], { label: string; variant: "default" | "secondary" | "outline" }> = {
  translate: { label: "Would translate", variant: "default" },
  baseline: { label: "Kept (recorded as current)", variant: "outline" },
  skip: { label: "Up to date", variant: "secondary" },
};

function ScheduleFields({ value, onChange }: { value: Schedule; onChange: (v: Schedule) => void }) {
  const next = nextRun(value, new Date());
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-3 text-sm text-gray-700">
        <Switch checked={value.enabled} onCheckedChange={(v) => onChange({ ...value, enabled: v })} /> Run the translations on a schedule
      </label>
      <div className="grid max-w-3xl gap-4 sm:grid-cols-4">
        <div>
          <Label>Frequency</Label>
          <Select value={value.frequency} onValueChange={(v) => onChange({ ...value, frequency: v as Schedule["frequency"] })} disabled={!value.enabled}>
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

function ValueText({ v }: { v: Value }) {
  if (v == null || v === "" || (Array.isArray(v) && !v.length)) return <span className="text-gray-400">—</span>;
  if (!Array.isArray(v)) return <span className="whitespace-pre-line">{v}</span>;
  return (
    <ul className="list-disc space-y-0.5 pl-4">
      {v.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  );
}

export function SettingsClient({ initial, keyUsers }: { initial: SalsifyTasksSettings; keyUsers: { id: string; name: string; email: string }[] }) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [propsText, setPropsText] = useState(initial.translations.properties.join("\n"));
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sku, setSku] = useState("");
  const [all, setAll] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const setSalsify = (patch: Partial<SalsifyTasksSettings["salsify"]>) => setS({ ...s, salsify: { ...s.salsify, ...patch } });
  const setT = (patch: Partial<SalsifyTasksSettings["translations"]>) => setS({ ...s, translations: { ...s.translations, ...patch } });
  const setLang = (i: number, patch: Partial<SalsifyTasksSettings["translations"]["languages"][number]>) => setT({ languages: s.translations.languages.map((l, j) => (j === i ? { ...l, ...patch } : l)) });

  async function save() {
    setBusy("save");
    setNotice(null);
    const properties = propsText
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean);
    try {
      await apiFetch(`${API}/settings`, { method: "PATCH", json: { ...s, translations: { ...s.translations, properties } } });
      setNotice({ type: "success", text: "Settings saved." });
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    if (!sku.trim()) return;
    setBusy("test");
    setTest(null);
    setTestError(null);
    try {
      setTest(await apiFetch<TestResult>(`${API}/settings/test`, { method: "POST", json: { productId: sku.trim(), all } }));
    } catch (err) {
      setTestError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      {notice && <Alert variant={notice.type}>{notice.text}</Alert>}

      <Card>
        <CardHeader>
          <CardTitle>Salsify</CardTitle>
          <CardDescription>
            Which products are translated, and the key used to read and write them.
            <InfoTip label="Which products">{HELP.products}</InfoTip>
          </CardDescription>
        </CardHeader>
        <CardContent className="grid max-w-4xl gap-4 sm:grid-cols-2">
          <div>
            <Label>Organization ID</Label>
            <Input value={s.salsify.orgId} onChange={(e) => setSalsify({ orgId: e.target.value })} placeholder="s-00000000-0000-…" />
          </div>
          <div>
            <Label>Language property</Label>
            <Input value={s.salsify.languageProperty} onChange={(e) => setSalsify({ languageProperty: e.target.value })} />
            <p className="mt-1 text-xs text-gray-500">Lists the languages a product needs. Blank: the product isn&apos;t translated.</p>
          </div>
          <div>
            <Label>Status property</Label>
            <Input value={s.salsify.statusProperty} onChange={(e) => setSalsify({ statusProperty: e.target.value })} />
          </div>
          <div>
            <Label>Leave out products with this status</Label>
            <Input value={s.salsify.excludeValue} onChange={(e) => setSalsify({ excludeValue: e.target.value })} />
          </div>
          <div className="sm:col-span-2">
            <Label>
              Whose Salsify key scheduled runs use
              <InfoTip label="The Salsify key">{HELP.key}</InfoTip>
            </Label>
            <Select value={s.salsify.keyUserId ?? NONE} onValueChange={(v) => setSalsify({ keyUserId: v === NONE ? null : v })}>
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
            <p className="mt-1 text-xs text-gray-500">Only people who saved a Salsify key in My Profile are listed. The key needs edit rights.</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Translations</CardTitle>
          <CardDescription>
            What&apos;s translated, into which languages, and when. Translations come from Google Translate.
            <InfoTip label="Google Translate">{HELP.google}</InfoTip>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid max-w-4xl gap-4 sm:grid-cols-2">
            <div>
              <Label>
                Properties
                <InfoTip label="Lists and “|” lines">{HELP.lists}</InfoTip>
              </Label>
              <Textarea rows={8} value={propsText} onChange={(e) => setPropsText(e.target.value)} />
              <p className="mt-1 text-xs text-gray-500">One per line, exactly as named in Salsify. Each must be a localized property.</p>
            </div>
            <div>
              <Label>Translate from (Salsify locale)</Label>
              <Input value={s.translations.sourceLocale} onChange={(e) => setT({ sourceLocale: e.target.value })} className="max-w-[10rem]" />
              <p className="mt-1 text-xs text-gray-500">The English values are read from this locale and never changed.</p>
            </div>
          </div>

          <div className="max-w-3xl space-y-2">
            <Label>Languages</Label>
            <TableWrap>
              <thead>
                <tr>
                  <Th>
                    Name
                    <InfoTip label="Name">{HELP.language_name}</InfoTip>
                  </Th>
                  <Th>
                    Salsify locale
                    <InfoTip label="Salsify locale">{HELP.locale}</InfoTip>
                  </Th>
                  <Th>
                    Google code
                    <InfoTip label="Google code">{HELP.google_code}</InfoTip>
                  </Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {!s.translations.languages.length && <EmptyRow colSpan={4}>Add at least one language.</EmptyRow>}
                {s.translations.languages.map((l, i) => (
                  <Tr key={i}>
                    <Td>
                      <Input value={l.name} onChange={(e) => setLang(i, { name: e.target.value })} aria-label="Language name" />
                    </Td>
                    <Td>
                      <Input value={l.locale} onChange={(e) => setLang(i, { locale: e.target.value })} aria-label="Salsify locale" className="max-w-[8rem]" />
                    </Td>
                    <Td>
                      <Input value={l.google} onChange={(e) => setLang(i, { google: e.target.value })} aria-label="Google code" className="max-w-[6rem]" />
                    </Td>
                    <Td className="text-right">
                      <RowAction onClick={() => setT({ languages: s.translations.languages.filter((_, j) => j !== i) })} aria-label={`Remove ${l.name || "language"}`}>
                        <Trash2 className="h-4 w-4" />
                      </RowAction>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </TableWrap>
            <Button size="sm" variant="outline" onClick={() => setT({ languages: [...s.translations.languages, { name: "", locale: "", google: "" }] })}>
              <Plus className="h-4 w-4" /> Add a language
            </Button>
          </div>

          <ScheduleFields value={s.translations.schedule} onChange={(schedule) => setT({ schedule })} />

          <Button onClick={save} disabled={!!busy}>
            {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FlaskConical className="h-5 w-5 text-blue-600" /> Test translation
          </CardTitle>
          <CardDescription>
            Check one product before running: what a run would translate, and Google&apos;s translations. Nothing is written to Salsify. Uses the saved settings.
            <InfoTip label="Test translation">{HELP.test}</InfoTip>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            className="flex flex-wrap items-end gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void runTest();
            }}
          >
            <div className="w-64">
              <Label>SKU</Label>
              <Input value={sku} onChange={(e) => setSku(e.target.value)} placeholder="Salsify product ID" />
            </div>
            <label className="flex items-center gap-3 pb-2 text-sm text-gray-700">
              <Switch checked={all} onCheckedChange={setAll} /> Translate every value (also ones that are up to date)
            </label>
            <Button type="submit" variant="outline" disabled={!!busy || !sku.trim()}>
              {busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FlaskConical className="h-4 w-4" />} Test
            </Button>
          </form>
          {testError && <Alert>{testError}</Alert>}
          {test && (
            <div className="space-y-3">
              {test.excluded && <Alert variant="warning">This product&apos;s status is {test.status}, so runs leave it alone. The test shows what would happen otherwise.</Alert>}
              {!test.languages.length && <Alert variant="info">This product&apos;s {s.salsify.languageProperty} {test.unknownLanguages.length ? `(${test.unknownLanguages.join(", ")}) matches no language above` : "is blank and it has no English to translate yet"}, so it isn&apos;t translated.</Alert>}
              {test.languagesAdded && (
                <Alert variant="info">
                  This product&apos;s {s.salsify.languageProperty} is blank: a run would set it to <strong>{test.languages.join(", ")}</strong> and translate into them.
                </Alert>
              )}
              {test.languages.length > 0 && !test.languagesAdded && (
                <p className="text-sm text-gray-700">
                  Languages: <strong>{test.languages.join(", ")}</strong>
                  {test.unknownLanguages.length > 0 && <span className="text-amber-700"> (ignored: {test.unknownLanguages.join(", ")})</span>}
                </p>
              )}
              {test.rows.length > 0 && (
                <TableWrap>
                  <thead>
                    <tr>
                      <Th>Property</Th>
                      <Th>English</Th>
                      <Th>Now</Th>
                      <Th>Google&apos;s translation</Th>
                      <Th>A run would</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {test.rows.map((r) => (
                      <Tr key={`${r.property}-${r.locale}`}>
                        <Td className="whitespace-nowrap text-sm">
                          {r.property}
                          <div className="text-xs text-gray-500">
                            {r.language} ({r.locale})
                          </div>
                        </Td>
                        <Td className="max-w-xs text-xs text-gray-600">
                          <ValueText v={r.source} />
                        </Td>
                        <Td className="max-w-xs text-xs text-gray-600">
                          <ValueText v={r.before} />
                        </Td>
                        <Td className="max-w-xs text-xs">{r.error ? <span className="text-red-700">{r.error}</span> : <ValueText v={r.after} />}</Td>
                        <Td className="whitespace-nowrap">
                          <Badge variant={ACTION_LABEL[r.action].variant}>{ACTION_LABEL[r.action].label}</Badge>
                          {r.reason && <div className="mt-1 text-xs text-gray-500">{r.reason === "MISSING" ? "No value yet" : "English changed"}</div>}
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </TableWrap>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
