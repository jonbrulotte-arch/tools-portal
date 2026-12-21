"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Loader2, Plus, Trash2, Upload } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyRow, TableWrap, Td, Th, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";

const API = "/api/tools/shopify-listings/exclusions";
type Row = { id: string; sku: string; note: string | null; addedBy: string | null; createdAt: string };
type Notice = { type: "success" | "error" | "warning" | "info"; text: string } | null;

export function ExclusionsClient({ rows, canEdit }: { rows: Row[]; canEdit: boolean }) {
  const router = useRouter();
  const [skus, setSkus] = useState("");
  const [note, setNote] = useState("");
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const file = useRef<HTMLInputElement>(null);

  const shown = useMemo(() => {
    const q = filter.trim().toUpperCase();
    return q ? rows.filter((r) => r.sku.includes(q) || (r.note ?? "").toUpperCase().includes(q)) : rows;
  }, [rows, filter]);

  async function add(text: string) {
    setBusy(true);
    setNotice(null);
    try {
      const r = await apiFetch<{ added: number; already: number }>(API, { method: "POST", json: { skus: text, note: note || undefined } });
      setNotice({ type: "success", text: `Added ${r.added.toLocaleString()} SKU${r.added === 1 ? "" : "s"}${r.already ? `; ${r.already.toLocaleString()} were already on the list` : ""}.` });
      setSkus("");
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function importFile(f: File) {
    if (f.size > 2 * 1024 * 1024) return setNotice({ type: "error", text: "The file is over 2 MB." });
    // first column of a CSV, or one SKU per line of a text file
    const text = (await f.text())
      .split(/\r?\n/)
      .map((l) => l.split(",")[0])
      .join("\n");
    await add(text);
  }

  async function remove(ids: string[]) {
    setBusy(true);
    setNotice(null);
    try {
      const r = await apiFetch<{ removed: number }>(API, { method: "DELETE", json: { ids } });
      setNotice({ type: "success", text: `Removed ${r.removed.toLocaleString()}.` });
      setPicked(new Set());
      router.refresh();
    } catch (err) {
      setNotice({ type: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) => setPicked((p) => (p.has(id) ? new Set([...p].filter((x) => x !== id)) : new Set([...p, id])));

  return (
    <div className="space-y-6">
      {notice && <Alert variant={notice.type}>{notice.text}</Alert>}
      {canEdit && (
        <Card>
          <CardHeader>
            <CardTitle>Add SKUs</CardTitle>
            <CardDescription>The tool never touches a Shopify product with any of these SKUs, on any store: it isn&apos;t added to channels or deleted. Matching ignores upper and lower case.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
              <div>
                <Label>SKUs</Label>
                <Textarea rows={4} value={skus} onChange={(e) => setSkus(e.target.value)} placeholder={"One per line, or separated by commas\n00040R\n00029-KH"} />
              </div>
              <div>
                <Label>Note (optional)</Label>
                <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why, e.g. kept for a bundle" maxLength={300} />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => add(skus)} disabled={busy || !skus.trim()}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add
              </Button>
              <Button variant="outline" onClick={() => file.current?.click()} disabled={busy}>
                <Upload className="h-4 w-4" /> Import CSV
              </Button>
              <input
                ref={file}
                type="file"
                accept=".csv,.txt"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void importFile(f);
                }}
              />
            </div>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Excluded SKUs ({rows.length.toLocaleString()})</CardTitle>
            <CardDescription>Products with one of these SKUs are listed in the log as &ldquo;Excluded&rdquo; when they would otherwise have been changed.</CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Input className="w-56" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a SKU or note" />
            <Button variant="outline" asChild>
              <a href={`${API}?format=csv`}>
                <Download className="h-4 w-4" /> Export CSV
              </a>
            </Button>
            {canEdit && picked.size > 0 && (
              <Button variant="destructive" onClick={() => remove([...picked])} disabled={busy}>
                <Trash2 className="h-4 w-4" /> Remove {picked.size.toLocaleString()}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <TableWrap>
            <thead>
              <tr>
                {canEdit && (
                  <Th className="w-8">
                    <Checkbox checked={shown.length > 0 && shown.every((r) => picked.has(r.id))} onCheckedChange={(v) => setPicked(v ? new Set(shown.map((r) => r.id)) : new Set())} aria-label="Select all" />
                  </Th>
                )}
                <Th>SKU</Th>
                <Th>Note</Th>
                <Th>Added by</Th>
                <Th>Added</Th>
              </tr>
            </thead>
            <tbody>
              {!shown.length && <EmptyRow colSpan={5}>{rows.length ? "No SKU matches." : "No SKUs are excluded."}</EmptyRow>}
              {shown.map((r) => (
                <Tr key={r.id}>
                  {canEdit && (
                    <Td>
                      <Checkbox checked={picked.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label={`Select ${r.sku}`} />
                    </Td>
                  )}
                  <Td className="font-medium">{r.sku}</Td>
                  <Td className="text-gray-600">{r.note}</Td>
                  <Td className="text-xs text-gray-500">{r.addedBy}</Td>
                  <Td className="whitespace-nowrap text-xs text-gray-500">{formatDateTime(r.createdAt)}</Td>
                </Tr>
              ))}
            </tbody>
          </TableWrap>
        </CardContent>
      </Card>
    </div>
  );
}
