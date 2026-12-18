"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Download, Loader2, X } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyRow, TableWrap, Td, Th, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";

const API = "/api/tools/shopify-listings";
type Filters = { store: string; run: string; action: string; status: string; from: string; to: string; q: string };
type Snapshot = { handle?: string; vendor?: string; productType?: string; tags?: string[]; variants?: { title: string; sku: string | null; price: string; barcode: string | null }[]; images?: { url: string }[]; salsify?: { property: string; previous: Record<string, string[] | null>; parents?: { id: string; status: string; previous?: string[]; note?: string }[] } };
/** Salsify values as people read them: a yes/no property's true/false as Yes/No. */
const shown = (v: string[] | undefined) => v?.filter(Boolean).map((x) => (x === "true" ? "Yes" : x === "false" ? "No" : x)).join(", ") || "(blank)";
/** A SKU's value in Salsify before the tool changed it. */
const salsifyBefore = (prev: Record<string, string[] | null>, sku: string | null) => {
  const v = sku ? prev[sku.trim()] : undefined;
  return v === undefined ? "—" : v === null ? "not in Salsify" : shown(v);
};
type Row = { id: string; createdAt: string; store: string; productId: string; title: string; skus: string[]; action: "PUBLISH" | "DELETE" | "DRAFT"; status: string; detail: string | null; error: string | null; actorEmail: string | null; snapshot: Snapshot | null; runId: string | null };
type Result = { key: string; total: number; pageSize: number; rows: Row[] } | { key: string; error: string };

const STATUS: Record<string, { label: string; variant: "success" | "warning" | "destructive" | "secondary" | "outline" | "purple" }> = {
  DONE: { label: "Done", variant: "success" },
  PREVIEW: { label: "Preview", variant: "outline" },
  FAILED: { label: "Failed", variant: "destructive" },
  HELD_CAP: { label: "Held (cap)", variant: "warning" },
  SKIPPED_EXCLUDED: { label: "Excluded", variant: "secondary" },
  ZERO_PRICE: { label: "Error: $0.00 price", variant: "destructive" },
};
const ACTION: Record<string, string> = { PUBLISH: "Add to channels", DELETE: "Delete", DRAFT: "Move to Draft" };
const ANY = "__any";

function query(f: Filters, page: number) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
  if (page) q.set("page", String(page));
  return q.toString();
}

/** The numeric part of a Shopify ID, for the admin link. */
const numericId = (gid: string) => gid.split("/").pop() ?? gid;

export function LogClient({ stores, initial }: { stores: { id: string; name: string }[]; initial: Filters }) {
  const [filters, setFilters] = useState<Filters>(initial);
  const [search, setSearch] = useState(initial.q);
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [open, setOpen] = useState<string | null>(null);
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
  const storeById = new Map(stores.map((s) => [s.id, s.name]));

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
        <div>
          <CardTitle>Log</CardTitle>
          <CardDescription>Every change the tool made, planned in preview, held or skipped, newest first. Open a deleted product to see the copy saved before it was deleted.</CardDescription>
        </div>
        <Button variant="outline" asChild>
          <a href={`${API}/changes/export?${query(filters, 0)}`}>
            <Download className="h-4 w-4" /> Export to Excel
          </a>
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          {stores.length > 1 && pick("Store", filters.store, (v) => set({ store: v }), stores.map((s) => [s.id, s.name]))}
          {pick("Action", filters.action, (v) => set({ action: v }), Object.entries(ACTION))}
          {pick("Status", filters.status, (v) => set({ status: v }), Object.entries(STATUS).map(([k, v]) => [k, v.label]))}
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
            <Label>Search</Label>
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="SKU or product name, then Enter" />
          </form>
        </div>
        {filters.run && (
          <div className="flex items-center gap-2 text-sm text-gray-600">
            Showing one run&apos;s changes.
            <Button size="sm" variant="ghost" onClick={() => set({ run: "" })}>
              <X className="h-4 w-4" /> Show every run
            </Button>
          </div>
        )}
        {result && "error" in result && <Alert>{result.error}</Alert>}
        <TableWrap>
          <thead>
            <tr>
              <Th className="w-8" />
              <Th>Date</Th>
              {!filters.store && stores.length > 1 && <Th>Store</Th>}
              <Th>Action</Th>
              <Th>Status</Th>
              <Th>Product</Th>
              <Th>SKUs</Th>
              <Th>Detail</Th>
              <Th>By</Th>
            </tr>
          </thead>
          <tbody>
            {loading && !data && (
              <EmptyRow colSpan={9}>
                <Loader2 className="inline h-4 w-4 animate-spin" /> Loading…
              </EmptyRow>
            )}
            {data && !data.rows.length && <EmptyRow colSpan={9}>Nothing matches these filters.</EmptyRow>}
            {data?.rows.map((r) => (
              <Fragment key={r.id}>
                <Tr className={r.snapshot ? "cursor-pointer" : undefined} onClick={() => r.snapshot && setOpen(open === r.id ? null : r.id)}>
                  <Td className="text-gray-400">{r.snapshot ? open === r.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" /> : null}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(r.createdAt)}</Td>
                  {!filters.store && stores.length > 1 && <Td className="text-xs">{r.store}</Td>}
                  <Td className="whitespace-nowrap">{ACTION[r.action]}</Td>
                  <Td className="whitespace-nowrap">
                    <Badge variant={STATUS[r.status]?.variant ?? "secondary"}>{STATUS[r.status]?.label ?? r.status}</Badge>
                  </Td>
                  <Td className="max-w-xs">
                    <div className="truncate" title={r.title}>
                      {r.title}
                    </div>
                    <div className="text-xs text-gray-400">#{numericId(r.productId)}</div>
                  </Td>
                  <Td className="max-w-[12rem] text-xs">
                    <div className="truncate" title={r.skus.join(", ")}>
                      {r.skus.join(", ") || "—"}
                    </div>
                  </Td>
                  <Td className="max-w-sm text-xs">
                    {r.detail}
                    {r.error && <div className="text-red-700">{r.error}</div>}
                  </Td>
                  <Td className="text-xs text-gray-500">{r.actorEmail}</Td>
                </Tr>
                {open === r.id && r.snapshot && (
                  <tr className="border-t border-gray-100 bg-gray-50">
                    <td colSpan={9} className="px-6 py-4 text-sm">
                      <div className="mb-2 font-medium text-gray-900">Saved before deleting</div>
                      <div className="grid gap-1 text-gray-700 sm:grid-cols-2">
                        <div>Handle: {r.snapshot.handle || "—"}</div>
                        <div>Vendor: {r.snapshot.vendor || "—"}</div>
                        <div>Type: {r.snapshot.productType || "—"}</div>
                        <div>Tags: {r.snapshot.tags?.join(", ") || "—"}</div>
                      </div>
                      {!!r.snapshot.variants?.length && (
                        <table className="mt-3 text-xs">
                          <thead>
                            <tr className="text-left text-gray-500">
                              <th className="pr-6">Variant</th>
                              <th className="pr-6">SKU</th>
                              <th className="pr-6">Price</th>
                              <th className="pr-6">Barcode</th>
                              {r.snapshot.salsify && <th>{r.snapshot.salsify.property} before</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {r.snapshot.variants.map((v, i) => (
                              <tr key={i}>
                                <td className="pr-6">{v.title}</td>
                                <td className="pr-6">{v.sku || "—"}</td>
                                <td className="pr-6">{v.price}</td>
                                <td className="pr-6">{v.barcode || "—"}</td>
                                {r.snapshot?.salsify && <td>{salsifyBefore(r.snapshot.salsify.previous, v.sku)}</td>}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                      {!!r.snapshot.salsify?.parents?.length && (
                        <div className="mt-3 text-xs text-gray-700">
                          {r.snapshot.salsify.parents.map((x) => (
                            <div key={x.id}>
                              Parent record {x.id}: {x.status === "hidden" ? `${r.snapshot?.salsify?.property} before: ${shown(x.previous)}` : x.note}
                            </div>
                          ))}
                        </div>
                      )}
                      {!!r.snapshot.images?.length && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {r.snapshot.images.slice(0, 8).map((im) => (
                            <a key={im.url} href={im.url} target="_blank" rel="noreferrer" className="text-xs text-blue-600 hover:underline">
                              Image
                            </a>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </TableWrap>
        {data && data.total > data.pageSize && (
          <div className="flex items-center justify-between text-sm text-gray-600">
            <span>
              {data.total.toLocaleString()} entries · page {page + 1} of {pages}
              {filters.store && ` · ${storeById.get(filters.store) ?? ""}`}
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
