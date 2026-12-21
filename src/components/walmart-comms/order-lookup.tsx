"use client";

import { useState } from "react";
import { Copy, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TableWrap, Th, Td, Tr } from "@/components/ui/table";
import { apiFetch } from "@/lib/client-fetch";

type Status = { status: string; qty: string; reason: string; date: string | null };
type Summary = { po: string; customerOrderId: string; orderDate: string | null; shipBy: string | null; lines: { line: string; sku: string; qty: string; intentToCancel: boolean; statuses: Status[] }[] };
type Found = { foundBy: "purchaseOrderId" | "customerOrderId"; orders: unknown[]; summary: Summary[] };

const when = (d: string | null) => (d ? new Date(d).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "");

/** Settings → Walmart API: read one order as Walmart returns it, without the customer's details. */
export function OrderLookup() {
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [copied, setCopied] = useState(false);
  const json = found ? JSON.stringify(found.orders.length === 1 ? found.orders[0] : found.orders, null, 2) : "";

  async function lookUp() {
    setBusy(true);
    setError("");
    setFound(null);
    setCopied(false);
    try {
      setFound(await apiFetch<Found>("/api/tools/walmart-comms/settings/order-lookup", { method: "POST", json: { id: id.trim() } }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 border-t border-gray-200 pt-4">
      <div>
        <Label htmlFor="w-lookup">Look up an order</Label>
        <p className="text-xs text-gray-500 mb-1">
          Shows an order exactly as Walmart&apos;s API returns it, to check what Walmart has filled in. Read-only. Customer names, addresses, phone numbers and emails are removed.
        </p>
        <div className="flex gap-2">
          <Input
            id="w-lookup"
            inputMode="numeric"
            value={id}
            onChange={(e) => setId(e.target.value)}
            onKeyDown={(e) => {
              // this sits inside the settings form: Enter looks up instead of saving
              if (e.key !== "Enter") return;
              e.preventDefault();
              if (id.trim() && !busy) void lookUp();
            }}
            placeholder="Purchase order or customer order number"
            className="max-w-sm"
          />
          <Button type="button" variant="outline" onClick={() => void lookUp()} disabled={busy || !id.trim()}>
            <Search className="h-4 w-4" /> {busy ? "Looking up…" : "Look up"}
          </Button>
        </div>
      </div>
      {error && <Alert variant="error">{error}</Alert>}
      {found && (
        <>
          {found.summary.map((o) => (
            <div key={o.po} className="space-y-2">
              <p className="text-sm text-gray-700">
                PO <span className="font-mono">{o.po}</span> · customer order <span className="font-mono">{o.customerOrderId}</span>
                {o.orderDate && <> · ordered {when(o.orderDate)}</>}
                {o.shipBy && <> · ship by {when(o.shipBy)}</>}
                {found.foundBy === "customerOrderId" && <span className="text-gray-500"> (found by customer order number)</span>}
              </p>
              <TableWrap>
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <Th>Line</Th>
                      <Th>SKU</Th>
                      <Th>Qty</Th>
                      <Th>Status</Th>
                      <Th>Status qty</Th>
                      <Th>Reason</Th>
                      <Th>Status date</Th>
                      <Th>Cancel requested</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {o.lines.flatMap((l) =>
                      (l.statuses.length ? l.statuses : [{ status: "", qty: "", reason: "", date: null }]).map((s, i) => (
                        <Tr key={`${l.line}-${i}`}>
                          <Td>{i === 0 ? l.line : ""}</Td>
                          <Td className="font-mono">{i === 0 ? l.sku : ""}</Td>
                          <Td>{i === 0 ? l.qty : ""}</Td>
                          <Td>{s.status}</Td>
                          <Td>{s.qty}</Td>
                          <Td className="font-mono text-xs">{s.reason}</Td>
                          <Td>{when(s.date)}</Td>
                          <Td>{i === 0 && l.intentToCancel ? <span className="font-medium text-red-700">Yes</span> : ""}</Td>
                        </Tr>
                      )),
                    )}
                  </tbody>
                </table>
              </TableWrap>
            </div>
          ))}
          <div className="flex items-center justify-between">
            <p className="text-xs text-gray-500">Everything Walmart returned (customer details removed):</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                void navigator.clipboard.writeText(json).then(
                  () => setCopied(true),
                  () => setCopied(false),
                )
              }
            >
              <Copy className="h-4 w-4" /> {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <pre className="max-h-96 overflow-auto rounded-md border border-gray-200 bg-gray-50 p-3 text-xs font-mono text-gray-800">{json}</pre>
        </>
      )}
    </div>
  );
}
