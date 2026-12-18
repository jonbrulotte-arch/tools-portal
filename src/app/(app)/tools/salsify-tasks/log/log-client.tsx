"use client";

import { useEffect, useMemo, useState } from "react";
import { Download, ExternalLink, Loader2, X } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InfoTip } from "@/components/ui/info-tip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyRow, TableWrap, Td, Th, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";
import { salsifyProductUrl } from "@/lib/salsify";
import { HELP } from "@/lib/salsify-tasks/help-text";

const API = "/api/tools/salsify-tasks";
const ANY = "__any";
type Filters = { run: string; property: string; locale: string; reason: string; status: string; from: string; to: string; q: string };
type Value = string | string[] | null;
type Row = { id: string; createdAt: string; runId: string | null; productId: string; property: string; locale: string; reason: "MISSING" | "ENGLISH_CHANGED" | "LANGUAGES_SET"; source: Value; before: Value; after: Value; status: "DONE" | "FAILED"; error: string | null };
type Result = { key: string; total: number; pageSize: number; rows: Row[] } | { key: string; error: string };

const REASON: Record<string, string> = { MISSING: "Missing", ENGLISH_CHANGED: "English changed", LANGUAGES_SET: "Languages added" };
const STATUS: Record<string, { label: string; variant: "success" | "destructive" }> = { DONE: { label: "Written", variant: "success" }, FAILED: { label: "Failed", variant: "destructive" } };

function query(f: Filters, page: number) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
  if (page) q.set("page", String(page));
  return q.toString();
}

/** A value as people read it: a list one item per line. */
function ValueCell({ v, muted }: { v: Value; muted?: boolean }) {
  if (v == null || (Array.isArray(v) && !v.length) || v === "") return <span className="text-gray-400">—</span>;
  const items = Array.isArray(v) ? v : [v];
  return (
    <div className={`max-h-40 overflow-y-auto whitespace-pre-line text-xs ${muted ? "text-gray-500" : "text-gray-800"}`}>
      {items.length > 1 ? (
        <ul className="list-disc space-y-0.5 pl-4">
          {items.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      ) : (
        items[0]
      )}
    </div>
  );
}

export function LogClient({ initial, properties, languages, orgId, retentionDays }: { initial: Filters; properties: string[]; languages: { locale: string; name: string }[]; orgId: string; retentionDays: number }) {
  const [filters, setFilters] = useState<Filters>(initial);
  const [search, setSearch] = useState(initial.q);
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const key = useMemo(() => query(filters, page), [filters, page]);
  const loading = result?.key !== key;

  useEffect(() => {
    let live = true;
    apiFetch<{ total: number; pageSize: number; rows: Row[] }>(`${API}/changes?${key}`)
      .then((r) => live && setResult({ key, ...r }))
      .catch((err: Error) => live && setResult({ key, error: err.message }));
    // keep the address bar in step, so a filtered log can be shared
    window.history.replaceState(null, "", `?${query(filters, 0)}`);
    return () => {
      live = false;
    };
  }, [key, filters]);

  const set = (patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(0);
  };
  const data = result && "rows" in result ? result : null;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const langName = new Map(languages.map((l) => [l.locale, l.name]));

  const pick = (label: string, value: string, onChange: (v: string) => void, options: [string, string][]) => (
    <div className="min-w-[10rem]">
      <Label>{label}</Label>
      <Select value={value || ANY} onValueChange={(v) => onChange(v === ANY ? "" : v)}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>Any</SelectItem>
          {options.map(([v, l]) => (
            <SelectItem key={v} value={v}>
              {l}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="max-w-3xl">
          <CardTitle>Log</CardTitle>
          <CardDescription>
            Every translated value, and every blank Translation Language filled in, written to Salsify (or that failed), newest first, with the English it came from and the value it replaced. Kept {retentionDays} days. Values recorded as current or already up to date aren&apos;t listed.
            <InfoTip label="Why a value is translated">{HELP.rules}</InfoTip>
          </CardDescription>
        </div>
        <Button variant="outline" asChild>
          <a href={`${API}/changes/export?${query(filters, 0)}`}>
            <Download className="h-4 w-4" /> Export to Excel
          </a>
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          {pick("Property", filters.property, (v) => set({ property: v }), properties.map((p) => [p, p]))}
          {pick("Language", filters.locale, (v) => set({ locale: v }), languages.map((l) => [l.locale, `${l.name} (${l.locale})`]))}
          {pick("Why", filters.reason, (v) => set({ reason: v }), Object.entries(REASON))}
          {pick("Result", filters.status, (v) => set({ status: v }), Object.entries(STATUS).map(([k, v]) => [k, v.label]))}
          <div>
            <Label>From</Label>
            <Input type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} />
          </div>
          <div>
            <Label>To</Label>
            <Input type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} />
          </div>
          <form
            className="min-w-[14rem] flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              set({ q: search.trim() });
            }}
          >
            <Label>SKU</Label>
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="SKU, then Enter" />
          </form>
        </div>
        {filters.run && (
          <div className="flex items-center gap-2 text-sm text-gray-600">
            Showing one run&apos;s values.
            <Button size="sm" variant="ghost" onClick={() => set({ run: "" })}>
              <X className="h-4 w-4" /> Show every run
            </Button>
          </div>
        )}
        {result && "error" in result && <Alert>{result.error}</Alert>}
        <TableWrap>
          <thead>
            <tr>
              <Th>Date</Th>
              <Th>SKU</Th>
              <Th>Property</Th>
              <Th>English</Th>
              <Th>Translation</Th>
              <Th>Before</Th>
              <Th>Result</Th>
            </tr>
          </thead>
          <tbody>
            {loading && !data && (
              <EmptyRow colSpan={7}>
                <Loader2 className="inline h-4 w-4 animate-spin" /> Loading…
              </EmptyRow>
            )}
            {data && !data.rows.length && <EmptyRow colSpan={7}>Nothing matches these filters.</EmptyRow>}
            {data?.rows.map((r) => {
              const url = salsifyProductUrl(orgId, r.productId);
              return (
                <Tr key={r.id}>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(r.createdAt)}</Td>
                  <Td className="whitespace-nowrap font-mono text-sm">
                    {url ? (
                      <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-600 hover:underline">
                        {r.productId} <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : (
                      r.productId
                    )}
                  </Td>
                  <Td className="text-sm">
                    {r.property}
                    {r.locale && (
                      <div className="text-xs text-gray-500">
                        {langName.get(r.locale) ?? r.locale} ({r.locale})
                      </div>
                    )}
                  </Td>
                  <Td className="max-w-xs">{r.reason === "LANGUAGES_SET" ? <span className="text-xs text-gray-400">(was blank)</span> : <ValueCell v={r.source} muted />}</Td>
                  <Td className="max-w-xs">
                    <ValueCell v={r.after} />
                  </Td>
                  <Td className="max-w-xs">
                    <ValueCell v={r.before} muted />
                  </Td>
                  <Td className="whitespace-nowrap">
                    <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
                    <div className="mt-1 text-xs text-gray-500">{REASON[r.reason]}</div>
                    {r.error && <div className="mt-1 max-w-[16rem] whitespace-normal text-xs text-red-700">{r.error}</div>}
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </TableWrap>
        {data && data.total > data.pageSize && (
          <div className="flex items-center justify-between text-sm text-gray-600">
            <span>
              {data.total.toLocaleString()} values · page {page + 1} of {pages}
            </span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={page === 0 || loading} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <Button size="sm" variant="outline" disabled={page + 1 >= pages || loading} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
