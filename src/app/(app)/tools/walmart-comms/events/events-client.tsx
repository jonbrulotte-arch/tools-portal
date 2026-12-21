"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, Download, Search, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableWrap, Th, Td, Tr, EmptyRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import { formatDateTime } from "@/lib/utils";
import { EVENT_STATUSES } from "@/lib/walmart-comms/event-filter";
import { WALMART_EVENT_TYPES, eventTypeLabel } from "@/lib/walmart-comms/types";

type Event = {
  id: string;
  type: string;
  title: string;
  occurredAt: string;
  po: string | null;
  customerOrderId: string | null;
  returnOrderId: string | null;
  sku: string | null;
  details: { label: string; value: string }[];
  delivery: "off" | "immediate" | "digest";
  notifiedAt: string | null;
  notifyError: string | null;
  sentTo: string[];
};
type Filters = { type: string; status: string; q: string; from: string; to: string };
const ALL = "all";

function EmailStatus({ e }: { e: Event }) {
  if (e.notifiedAt) return <Badge variant="success">Emailed</Badge>;
  if (e.delivery === "off") return <Badge variant="secondary">Not emailed</Badge>;
  if (e.notifyError) return <Badge variant="destructive">Email failed</Badge>;
  return <Badge variant="warning">{e.delivery === "digest" ? "In next summary" : "Waiting"}</Badge>;
}

export function EventsClient(props: { canResend: boolean; single: boolean; filters: Filters; page: number; pages: number; total: number; events: Event[] }) {
  const router = useRouter();
  const [q, setQ] = useState(props.filters.q);
  const [open, setOpen] = useState<Event | null>(props.single ? (props.events[0] ?? null) : null);
  const [resend, setResend] = useState<{ ok: boolean; text: string } | "busy" | null>(null);

  const go = (patch: Partial<Filters> & { page?: number }) => {
    const merged = { ...props.filters, page: props.page, ...patch };
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v && v !== ALL && !(k === "page" && Number(v) === 1)) p.set(k, String(v));
    router.push(`/tools/walmart-comms/events${p.size ? `?${p}` : ""}`);
  };
  const exportQs = new URLSearchParams(Object.entries(props.filters).filter(([, v]) => v));

  async function doResend(e: Event) {
    setResend("busy");
    try {
      const r = await apiFetch<{ message: string }>(`/api/tools/walmart-comms/events/${e.id}/resend`, { method: "POST" });
      setResend({ ok: true, text: r.message });
      router.refresh();
    } catch (err) {
      setResend({ ok: false, text: (err as Error).message });
    }
  }

  const select = (label: string, key: "type" | "status", options: readonly { value: string; label: string }[]) => (
    <div className="w-56">
      <Label>{label}</Label>
      <Select value={props.filters[key] || ALL} onValueChange={(v) => go({ [key]: v === ALL ? "" : v, page: 1 })}>
        <SelectTrigger className="[&>span]:truncate [&>span]:text-left">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All</SelectItem>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-4">
        {select("Type", "type", WALMART_EVENT_TYPES.map((t) => ({ value: t.key, label: t.label })))}
        {select("Email", "status", EVENT_STATUSES)}
        <div>
          <Label htmlFor="from">From</Label>
          <Input id="from" type="date" value={props.filters.from} onChange={(e) => go({ from: e.target.value, page: 1 })} className="w-40" />
        </div>
        <div>
          <Label htmlFor="to">To</Label>
          <Input id="to" type="date" value={props.filters.to} onChange={(e) => go({ to: e.target.value, page: 1 })} className="w-40" />
        </div>
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            go({ q, page: 1 });
          }}
        >
          <div>
            <Label htmlFor="q">PO, order, return or SKU</Label>
            <Input id="q" value={q} onChange={(e) => setQ(e.target.value)} className="w-56" placeholder="Search" />
          </div>
          <Button type="submit" variant="outline">
            <Search className="h-4 w-4" />
          </Button>
        </form>
        <a href={`/api/tools/walmart-comms/events/export${exportQs.size ? `?${exportQs}` : ""}`} className="ml-auto">
          <Button variant="outline" type="button">
            <Download className="h-4 w-4" /> Export CSV
          </Button>
        </a>
      </div>
      {props.single && (
        <Alert variant="info">
          Showing one event.{" "}
          <button type="button" className="font-medium underline" onClick={() => router.push("/tools/walmart-comms/events")}>
            Show all events
          </button>
        </Alert>
      )}

      <TableWrap>
        <thead>
          <tr>
            <Th>When</Th>
            <Th>Event</Th>
            <Th>Type</Th>
            <Th>Email</Th>
          </tr>
        </thead>
        <tbody>
          {props.events.length === 0 && <EmptyRow colSpan={4}>No events{Object.values(props.filters).some(Boolean) ? " match these filters" : " yet"}.</EmptyRow>}
          {props.events.map((e) => (
            <Tr
              key={e.id}
              className="cursor-pointer hover:bg-gray-50"
              onClick={() => {
                setResend(null);
                setOpen(e);
              }}
            >
              <Td className="whitespace-nowrap text-sm">{formatDateTime(e.occurredAt)}</Td>
              <Td>
                <span className="font-medium text-gray-900">{e.title}</span>
                <span className="block text-xs text-gray-500">{[e.po && `PO ${e.po}`, e.returnOrderId && `Return ${e.returnOrderId}`, e.sku && `SKU ${e.sku}`].filter(Boolean).join(" · ")}</span>
              </Td>
              <Td className="text-sm whitespace-nowrap">{eventTypeLabel(e.type)}</Td>
              <Td>
                <EmailStatus e={e} />
                {e.notifyError && !e.notifiedAt && <span className="block text-xs text-red-700 max-w-72 line-clamp-2">{e.notifyError}</span>}
              </Td>
            </Tr>
          ))}
        </tbody>
      </TableWrap>

      <div className="flex items-center justify-between text-sm text-gray-600">
        <span>
          {props.total.toLocaleString()} event{props.total === 1 ? "" : "s"} · page {props.page} of {props.pages}
        </span>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={props.page <= 1} onClick={() => go({ page: props.page - 1 })}>
            <ChevronLeft className="h-4 w-4" /> Newer
          </Button>
          <Button size="sm" variant="outline" disabled={props.page >= props.pages} onClick={() => go({ page: props.page + 1 })}>
            Older <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{open?.title}</DialogTitle>
            <DialogDescription>{open && `${eventTypeLabel(open.type)} · ${formatDateTime(open.occurredAt)}`}</DialogDescription>
          </DialogHeader>
          {open && (
            <div className="space-y-4 text-sm">
              <dl className="grid grid-cols-[10rem_1fr] gap-x-3 gap-y-1">
                {open.po && (
                  <>
                    <dt className="text-gray-500">PO</dt>
                    <dd className="text-gray-900">{open.po}</dd>
                  </>
                )}
                {open.returnOrderId && (
                  <>
                    <dt className="text-gray-500">Return order</dt>
                    <dd className="text-gray-900">{open.returnOrderId}</dd>
                  </>
                )}
                {open.details.map((d, i) => (
                  <div key={i} className="contents">
                    <dt className="text-gray-500">{d.label}</dt>
                    <dd className="text-gray-900 break-words">{d.value}</dd>
                  </div>
                ))}
              </dl>
              <div className="rounded-lg border border-gray-200 p-3 space-y-1">
                <div className="flex items-center gap-2">
                  <EmailStatus e={open} />
                  {open.notifiedAt && <span className="text-gray-600">{formatDateTime(open.notifiedAt)}</span>}
                </div>
                {open.sentTo.length > 0 && <p className="text-xs text-gray-600 break-all">To {open.sentTo.join(", ")}</p>}
                {open.notifyError && !open.notifiedAt && <p className="text-xs text-red-700">{open.notifyError}</p>}
              </div>
              {props.canResend && (
                <Button type="button" variant="outline" onClick={() => doResend(open)} disabled={resend === "busy"}>
                  <Send className="h-4 w-4" /> {resend === "busy" ? "Sending…" : open.notifiedAt ? "Email again" : "Email now"}
                </Button>
              )}
              {resend && resend !== "busy" && <Alert variant={resend.ok ? "success" : "error"}>{resend.text}</Alert>}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
