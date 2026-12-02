"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Alert } from "@/components/ui/alert";
import { Switch } from "@/components/ui/switch";
import { TableWrap, Th, Td, Tr, EmptyRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";
import type { ChannelFilter } from "@/lib/settings";
import type { ChannelList } from "@/lib/shipping/channel-list";

// Checklists of the channels in the newest cost report (with their packages per carrier), for the blended cost's
// channel filter and for the channels whose destination company is kept (Shipping Rates settings).

const key = (s: string) => s.trim().toLowerCase();

/** A searchable checklist of channels: the newest cost report's (and, with `mango`, Mango's marketplace names). */
export function ChannelChecklist({ selected, onChange, mango = false, summary }: { selected: string[]; onChange: (v: string[]) => void; mango?: boolean; summary?: (s: { kept: number; total: number; noChannel: number }) => string }) {
  const [list, setList] = useState<ChannelList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    let live = true;
    apiFetch<ChannelList>("/api/tools/shipping-rates/channels")
      .then((l) => live && setList(l))
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, []);

  const picked = useMemo(() => new Set(selected.map(key)), [selected]);
  const toggle = (name: string, on: boolean) => onChange(on ? [...selected.filter((x) => key(x) !== key(name)), name] : selected.filter((x) => key(x) !== key(name)));
  const t = q.trim().toLowerCase();
  const mangoNames = mango ? (list?.mango ?? []) : [];
  const rows = [
    ...(list?.channels ?? []).map((c) => ({ name: c.name, usps: c.usps, ups: c.ups, mango: null as number | null })),
    ...mangoNames.map((m) => ({ name: m.name, usps: 0, ups: 0, mango: m.shipments })),
    // ticked names no longer in the lists stay visible so they can be unticked
    ...selected.filter((x) => list && !list.channels.some((c) => key(c.name) === key(x)) && !mangoNames.some((m) => key(m.name) === key(x))).map((name) => ({ name, usps: 0, ups: 0, mango: null })),
  ].filter((r) => !t || r.name.toLowerCase().includes(t));
  const kept = (list?.channels ?? []).filter((c) => picked.has(key(c.name))).reduce((a, c) => a + c.usps + c.ups, 0);
  const total = (list?.channels ?? []).reduce((a, c) => a + c.usps + c.ups, 0) + (list?.noChannel ?? 0);

  if (error) return <Alert>{error}</Alert>;
  if (!list)
    return (
      <p className="flex items-center gap-2 text-sm text-gray-500">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading the channels in the newest cost report…
      </p>
    );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a channel" className="pl-9" aria-label="Find a channel" />
        </div>
        <p className="text-xs text-gray-500">{summary ? summary({ kept, total, noChannel: list.noChannel }) : `${selected.length} ticked.`}</p>
      </div>
      <TableWrap className="max-h-96 overflow-y-auto">
        <thead>
          <tr>
            <Th className="w-10" />
            <Th>Channel or marketplace</Th>
            <Th className="text-right">USPS</Th>
            <Th className="text-right">UPS</Th>
            <Th className="text-right">USPS share</Th>
            <Th>Seen in</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Tr key={`${r.name}|${r.mango ?? ""}`}>
              <Td>
                <Checkbox checked={picked.has(key(r.name))} onCheckedChange={(v) => toggle(r.name, v === true)} aria-label={`Tick ${r.name}`} />
              </Td>
              <Td className="font-medium">{r.name}</Td>
              <Td className="text-right tabular-nums">{r.mango == null ? r.usps.toLocaleString() : "—"}</Td>
              <Td className="text-right tabular-nums">{r.mango == null ? r.ups.toLocaleString() : "—"}</Td>
              <Td className="text-right tabular-nums">{r.mango == null && r.usps + r.ups ? `${Math.round((r.usps / (r.usps + r.ups)) * 100)}%` : "—"}</Td>
              <Td className="text-xs text-gray-500">{r.mango == null ? (r.usps + r.ups ? "Cost report" : "Ticked earlier") : `Mango orders (${r.mango.toLocaleString()})`}</Td>
            </Tr>
          ))}
          {!rows.length && <EmptyRow colSpan={6}>No channels match.</EmptyRow>}
        </tbody>
      </TableWrap>
    </div>
  );
}

/** Settings → Blended cost method → "Only count selected channels". */
export function ChannelPicker({ value, onChange }: { value: ChannelFilter; onChange: (v: ChannelFilter) => void }) {
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-3 text-sm text-gray-700">
        <Switch checked={value.enabled} onCheckedChange={(v) => onChange({ ...value, enabled: v })} />
        Only count selected channels
      </label>
      <p className="-mt-1 max-w-3xl text-xs text-gray-500">
        Some customers ship prepaid on our account under agreements that dictate the carrier (retailer routing guides). Tick the channels whose shipments should shape the blended cost: only their packages feed the zone mix, residential share, warehouse split, carrier mix and UPS surcharges, and only their orders count as a product&apos;s own shipments. Packages with no channel are left out. The reality check and the Carrier choice report use the same packages. Off: every prepaid package counts, as before.
      </p>
      {value.enabled && (
        <>
          {!value.include.length && <Alert variant="warning">Nothing is ticked, so every package still counts. Tick the channels to count.</Alert>}
          <ChannelChecklist
            selected={value.include}
            onChange={(include) => onChange({ ...value, include })}
            mango
            summary={({ kept, total, noChannel }) =>
              `${value.include.length} ticked${total ? `: ${kept.toLocaleString()} of ${total.toLocaleString()} packages in the newest cost report would count` : ""}${noChannel ? ` (${noChannel.toLocaleString()} have no channel and never count)` : ""}.`
            }
          />
          <p className="text-xs text-gray-500">
            A product&apos;s own shipment is matched by its cost report channel, else Mango&apos;s marketplace name, so tick both spellings where they differ (for example Walmart-MP and walmart). Names match ignoring capitals.
          </p>
        </>
      )}
    </div>
  );
}
