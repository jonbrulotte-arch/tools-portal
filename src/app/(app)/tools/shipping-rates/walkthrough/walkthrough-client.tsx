"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Circle, MinusCircle, Printer, Route } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableWrap, Td, Th, Tr } from "@/components/ui/table";
import { InfoTip } from "@/components/ui/info-tip";
import { apiFetch } from "@/lib/client-fetch";
import { cn } from "@/lib/utils";
import type { Rule, WalkStep, Walkthrough } from "@/lib/shipping/walkthrough";
import { ModeBadge } from "../quotes/quotes-client";

export function WalkthroughClient(props: { mode: string; hasKey: boolean; orgSet: boolean; canManageSettings: boolean; runs: { id: string; label: string }[] }) {
  const [part, setPart] = useState("");
  const [runId, setRunId] = useState(props.runs[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [w, setW] = useState<Walkthrough | null>(null);
  const ready = props.hasKey && props.orgSet;

  async function run(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setW(null);
    try {
      const r = await apiFetch<{ walkthrough: Walkthrough }>("/api/tools/shipping-rates/walkthrough", { method: "POST", json: { partNumber: part, runId: runId || null } });
      setW(r.walkthrough);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card className="print:hidden">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            SKU walk-through <ModeBadge mode={props.mode} />
          </CardTitle>
          <CardDescription>
            Enter a part number to quote it live from every warehouse and see how its blended cost is worked out, one step at a time: its billable weight, which warehouse ships it, how far orders go, which carrier is used, the surcharges, every price and the final average, each with the reasoning in plain language.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!props.hasKey && (
            <Alert variant="info">
              Add your own Salsify API key in{" "}
              <Link href="/profile" className="font-medium underline">
                My Profile
              </Link>{" "}
              to look parts up.
            </Alert>
          )}
          {props.hasKey && !props.orgSet && (
            <Alert variant="info">
              The Salsify organization ID isn&apos;t set yet
              {props.canManageSettings ? (
                <>
                  {" "}
                  (
                  <Link href="/tools/shipping-rates/settings" className="font-medium underline">
                    Settings → Salsify
                  </Link>
                  )
                </>
              ) : (
                " (ask whoever manages this tool's settings)"
              )}
              .
            </Alert>
          )}
          <form onSubmit={run} className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="wt-part" className="inline-flex items-center">
                Part number (SKU)
                <InfoTip label="Part number (SKU)">The part to walk through. Its shipping weight and box size are read from Salsify with your own API key, then it&apos;s quoted live from every warehouse to every zone.</InfoTip>
              </Label>
              <Input id="wt-part" value={part} onChange={(e) => setPart(e.target.value)} placeholder="e.g. 301111-KH" className="w-56" autoComplete="off" />
            </div>
            <div className="min-w-64 space-y-1.5">
              <Label className="inline-flex items-center">
                Compare with rate chart
                <InfoTip label="Compare with rate chart">The quote run (rate chart) whose prices are shown next to the live quotes and used as backup when a live quote fails. Its destination ZIPs are used for the live quotes too, so both prices are for the same trip.</InfoTip>
              </Label>
              <Select value={runId} onValueChange={setRunId}>
                <SelectTrigger className="[&>span]:truncate [&>span]:text-left">
                  <SelectValue placeholder="No quote runs yet" />
                </SelectTrigger>
                <SelectContent>
                  {props.runs.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button type="submit" disabled={!part.trim() || busy || !ready}>
              <Route className="h-4 w-4" /> {busy ? "Quoting and working it out…" : "Walk through"}
            </Button>
          </form>
          {busy && <p className="text-xs text-gray-500">Getting live quotes from every warehouse to every zone and reading Mango; this takes a little while.</p>}
          {error && <Alert>{error}</Alert>}
        </CardContent>
      </Card>

      {w && <WalkthroughView w={w} />}
    </div>
  );
}

function WalkthroughView({ w }: { w: Walkthrough }) {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>
                {w.partNumber}
                {w.name ? <span className="font-normal text-gray-500"> · {w.name}</span> : null}
              </CardTitle>
              <CardDescription>
                Quoted {w.quotedAt.slice(0, 16).replace("T", " ")} UTC{w.mode !== "live" ? " with simulated rates" : ""}.
              </CardDescription>
            </div>
            <Button variant="outline" size="sm" onClick={() => window.print()} className="print:hidden">
              <Printer className="h-4 w-4" /> Print
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <p className="inline-flex items-center text-xs font-medium uppercase tracking-wider text-gray-500">
              Blended cost
              <InfoTip label="Blended cost">
                The expected shipping cost of one order of this product: prices from each warehouse to each zone, weighted by where its orders really go, mixed between USPS and UPS the way they&apos;re really shipped, plus UPS surcharges, less what customers paid to expedite. The steps below show every part.
              </InfoTip>
            </p>
            <p className="text-3xl font-semibold text-gray-900">{w.cost ?? "—"}</p>
            <p className="text-sm text-gray-600">{w.headline}</p>
          </div>
          <ol className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {w.steps.map((s) => (
              <li key={s.id}>
                <a href={`#step-${s.id}`} className="text-blue-600 hover:underline">
                  {s.n}. {s.title}
                </a>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
      {w.steps.map((s) => (
        <StepCard key={s.id} step={s} />
      ))}
    </div>
  );
}

const RULE_ICON: Record<Rule["state"], { icon: typeof Circle; cls: string; label: string }> = {
  used: { icon: CheckCircle2, cls: "text-green-600", label: "Used" },
  skipped: { icon: MinusCircle, cls: "text-gray-400", label: "Didn't apply" },
  later: { icon: Circle, cls: "text-gray-300", label: "Not needed" },
};

function StepCard({ step: s }: { step: WalkStep }) {
  return (
    <Card id={`step-${s.id}`} className="scroll-mt-4 break-inside-avoid">
      <CardHeader>
        <CardTitle className="flex items-center gap-3">
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-600 text-sm font-semibold text-white">{s.n}</span>
          {s.title}
          {s.help ? <InfoTip label={s.title}>{s.help}</InfoTip> : null}
        </CardTitle>
        <CardDescription className="text-sm font-medium text-gray-900">{s.summary}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2 text-sm text-gray-700">
          {s.why.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </div>

        {s.rules && (
          <div>
            <p className="mb-1.5 inline-flex items-center text-xs font-medium uppercase tracking-wider text-gray-500">
              Rules, in the order they&apos;re tried
              <InfoTip label="Rules">The tool tries these in order. A green tick marks a rule that was used; a grey dash one that was checked and didn&apos;t apply; an empty circle one that wasn&apos;t needed because an earlier rule decided.</InfoTip>
            </p>
            <ol className="space-y-1.5">
              {s.rules.map((r, i) => {
                const { icon: Icon, cls, label } = RULE_ICON[r.state];
                return (
                  <li key={i} className={cn("flex items-start gap-2 text-sm", r.state === "used" ? "font-medium text-gray-900" : "text-gray-500")}>
                    <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", cls)} aria-label={label} />
                    <span>
                      {i + 1}. {r.text}
                      {r.note ? <span className="font-normal text-gray-500"> ({r.note})</span> : null}
                      {r.help ? <InfoTip label={`Rule ${i + 1}`}>{r.help}</InfoTip> : null}
                      {r.state === "used" ? <Badge variant="success" className="ml-2">Used</Badge> : null}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        )}

        {s.figures && s.figures.length > 0 && (
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {s.figures.map((f) => (
              <div key={f.label} className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                <dt className="inline-flex items-center text-xs text-gray-500">
                  {f.label}
                  {f.help ? <InfoTip label={f.label}>{f.help}</InfoTip> : null}
                </dt>
                <dd className="text-sm font-semibold text-gray-900">{f.value}</dd>
                {f.note && <dd className="text-xs text-gray-500">{f.note}</dd>}
              </div>
            ))}
          </dl>
        )}

        {s.formula && s.formula.length > 0 && (
          <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3">
            <p className="mb-1 inline-flex items-center text-xs font-medium uppercase tracking-wider text-gray-500">
              The working
              <InfoTip label="The working">The formulas this step uses, then the same arithmetic with this product&apos;s real numbers, so each figure can be checked by hand.</InfoTip>
            </p>
            <ul className="space-y-1 font-mono text-xs text-gray-800">
              {s.formula.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
          </div>
        )}

        {s.tables?.map((t, ti) => (
          <div key={ti} className="space-y-1.5">
            {t.title && <p className="text-sm font-medium text-gray-900">{t.title}</p>}
            <TableWrap>
              <thead>
                <tr>
                  {t.columns.map((c, i) => (
                    <Th key={i} className="px-3 py-2">
                      <span className="inline-flex items-center">
                        {c}
                        {t.columnHelp?.[i] ? <InfoTip label={c}>{t.columnHelp[i]}</InfoTip> : null}
                      </span>
                    </Th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {t.rows.map((r, ri) => (
                  <Tr key={ri} className={cn(t.highlight?.includes(ri) && "bg-blue-50 hover:bg-blue-50")}>
                    {r.map((c, ci) => (
                      <Td key={ci} className="whitespace-nowrap px-3 py-2 tabular-nums">
                        {c}
                      </Td>
                    ))}
                  </Tr>
                ))}
              </tbody>
            </TableWrap>
            {t.note && <p className="text-xs text-gray-500">{t.note}</p>}
          </div>
        ))}

        {s.warnings?.map((x, i) => (
          <Alert key={i} variant="warning">
            <span className="inline-flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              {x}
            </span>
          </Alert>
        ))}

        {s.result && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3">
            <p className="inline-flex items-center text-xs font-medium uppercase tracking-wider text-blue-700">
              Result
              <InfoTip label="Result">The blended cost per order: the carrier cost from the weighted average, less what customers paid to expedite (never below $0).</InfoTip>
            </p>
            <p className="text-2xl font-semibold text-blue-900">{s.result}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
