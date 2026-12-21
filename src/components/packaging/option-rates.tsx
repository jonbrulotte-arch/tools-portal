"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { BlendedPanel, shareLine } from "@/components/shipping/blended-cost";
import { BLEND_HELP } from "@/components/shipping/help-text";
import { apiFetch } from "@/lib/client-fetch";
import { cn } from "@/lib/utils";
import { packageKey, type OptionPackage, type OptionRates } from "@/lib/packaging/option-rates-view";

// The Configurator's "Carrier & blended rate": each packaging option is quoted with the Shipping Rates
// Generator (live quotes from every warehouse to every zone), one option at a time, best fit first.

const money = (v: number | null | undefined) => (v == null ? "—" : `$${v.toFixed(2)}`);
const pct = (v: number) => `${Math.round(v * 100)}%`;
const MAX_LB = 150;

/** A package to price: what the card calls it, and the part whose own mix the blend uses (null: none). */
export type RateRequest = { key: string; label: string; partNumber: string | null; pkg: OptionPackage };

export const rateRequest = (label: string, partNumber: string | null, pkg: OptionPackage): RateRequest => ({ key: `${packageKey(pkg)}|${partNumber ?? ""}`, label, partNumber, pkg });

export type RateState = { rates: OptionRates | null; error: string | null; status: "queued" | "quoting" | "done" | "stopped" };

/**
 * Quotes `requests` in order, one at a time. Results are kept per package (and part), so the same package
 * isn't quoted twice and a new analysis reuses what's already priced. `stop` ends the queue after the current
 * quote; `resume` (a card's Get rates) starts it again.
 */
export function useOptionRates(requests: RateRequest[]) {
  const [results, setResults] = useState<Record<string, { rates: OptionRates | null; error: string | null }>>({});
  const [active, setActive] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const inFlight = useRef(new Set<string>());
  const done = useRef(new Set<string>());
  const stoppedRef = useRef(false);
  const signature = requests.map((r) => r.key).join(",");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      for (const r of requests) {
        if (cancelled || stoppedRef.current) break;
        if (done.current.has(r.key) || inFlight.current.has(r.key)) continue;
        if (r.pkg.weight > MAX_LB) {
          done.current.add(r.key);
          setResults((x) => ({ ...x, [r.key]: { rates: null, error: `Over ${MAX_LB} lb: no parcel rate` } }));
          continue;
        }
        inFlight.current.add(r.key);
        setActive(r.key);
        try {
          const rates = await apiFetch<OptionRates>("/api/tools/packaging-configurator/option-rates", {
            method: "POST",
            json: { partNumber: r.partNumber, packaging: r.label, weight: r.pkg.weight, length: r.pkg.length, width: r.pkg.width, height: r.pkg.height },
          });
          setResults((x) => ({ ...x, [r.key]: { rates, error: null } }));
        } catch (err) {
          setResults((x) => ({ ...x, [r.key]: { rates: null, error: (err as Error).message } }));
        } finally {
          inFlight.current.delete(r.key);
          done.current.add(r.key);
        }
      }
      if (!cancelled) setActive(null);
    })();
    return () => {
      cancelled = true;
    };
    // the queue restarts when the packages to price change, or when it's resumed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, stopped]);

  const state = (key: string): RateState => {
    const r = results[key];
    if (r) return { ...r, status: "done" };
    if (active === key) return { rates: null, error: null, status: "quoting" };
    return { rates: null, error: null, status: stopped ? "stopped" : "queued" };
  };
  return {
    state,
    /** Each key's rates: undefined while not priced yet, null when it failed. */
    rates: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.rates])) as Record<string, OptionRates | null>,
    pending: requests.filter((r) => !results[r.key]).length,
    stopped,
    stop: () => {
      stoppedRef.current = true;
      setStopped(true);
    },
    resume: () => {
      stoppedRef.current = false;
      setStopped(false);
    },
  };
}

/** Replaces the rate-card chips on a packaging card: the blended cost per package and each carrier's average. */
export function CarrierBlendRow({ s, onResume, cheapest, title = "Carrier & blended rate" }: { s: RateState; onResume: () => void; cheapest?: boolean; title?: string }) {
  const [open, setOpen] = useState(false);
  const r = s.rates;
  const b = r?.blended ?? null;
  return (
    <div className="space-y-2 border-t border-gray-100 pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-gray-500">{title}</p>
        <InfoTip label="Carrier & blended rate">
          {BLEND_HELP.card} Here it&apos;s for this whole package, quoted with the Shipping Rates Generator from every warehouse to every zone at the package&apos;s size and weight.
        </InfoTip>
        {r && (
          <Badge variant={r.mode === "live" ? "success" : "warning"} className="px-1.5 py-0 text-[10px]">
            {r.mode === "live" ? "Live quotes" : "Simulated quotes"}
          </Badge>
        )}
        {cheapest && <Badge variant="success">Cheapest to ship</Badge>}
      </div>
      {s.status === "queued" && <p className="text-xs text-gray-500">Queued for quoting…</p>}
      {s.status === "quoting" && (
        <p className="flex items-center gap-2 text-xs text-gray-600">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Quoting every warehouse and zone…
        </p>
      )}
      {s.status === "stopped" && (
        <Button variant="outline" size="sm" onClick={onResume}>
          Get rates
        </Button>
      )}
      {s.error && <p className="text-xs text-red-700">{s.error}</p>}
      {r && (
        <div className="flex flex-wrap items-stretch gap-2">
          <div className={cn("rounded-lg border px-3 py-2", cheapest ? "border-green-300 bg-green-50" : "border-gray-200 bg-gray-50")}>
            <p className="text-xs text-gray-500">Blended cost per package</p>
            {b ? (
              <>
                <p className={cn("text-lg font-bold tabular-nums", b.incomplete ? "text-amber-700" : "text-gray-900")}>
                  {money(b.cost)}
                  {b.incomplete && <AlertTriangle className="ml-1 inline h-4 w-4 text-amber-600" aria-label="incomplete" />}
                </p>
                <p className="text-xs text-gray-500">
                  {money(b.best)} to {money(b.worst)}
                  {shareLine(b.shares, r.origins) && ` · ${shareLine(b.shares, r.origins)}`}
                </p>
              </>
            ) : (
              <p className="max-w-xs text-xs text-gray-600">Needs a processed cost report (Shipping Rates → Cost reports) for the warehouse and zone mix.</p>
            )}
          </div>
          <div className="rounded-lg border border-gray-200 bg-white px-3 py-2">
            <p className="text-xs text-gray-500">Carrier</p>
            <CarrierLine r={r} />
          </div>
        </div>
      )}
      {r && r.failed > 0 && (
        <p className="text-xs text-amber-700">
          {r.failed} of {r.quotes} quotes had no price (over a carrier&apos;s limit, or the quote failed).
        </p>
      )}
      {b && r && (
        <>
          <Button variant="ghost" size="sm" onClick={() => setOpen(!open)}>
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />} {open ? "Hide details" : "Details"}
          </Button>
          {open && <BlendedPanel b={b} origins={r.origins} />}
        </>
      )}
    </div>
  );
}

function CarrierLine({ r }: { r: OptionRates }) {
  const c = r.blended?.cheapest;
  const usps = c?.usps ?? r.averages.usps;
  const ups = c?.ups ?? r.averages.ups;
  const cheaper = c?.carrier ?? (usps != null && ups != null ? (usps <= ups ? "USPS" : "UPS") : usps != null ? "USPS" : ups != null ? "UPS" : null);
  const split = r.blended?.carrier;
  const own = split?.source === "product" && split.shipments && split.shipments.ups + split.shipments.usps > 0 ? split.shipments : null;
  return (
    <div className="text-sm">
      <p className="flex flex-wrap gap-x-3 tabular-nums">
        <span className={cn(cheaper === "USPS" ? "font-semibold text-green-700" : "text-gray-900")}>USPS {money(usps)}</span>
        <span className={cn(cheaper === "UPS" ? "font-semibold text-green-700" : "text-gray-900")}>UPS {money(ups)}</span>
      </p>
      <p className="text-xs text-gray-500">
        {cheaper ? `${cheaper} is cheaper on average` : "No carrier priced it"}
        {split &&
          (own
            ? ` · blended at this part's own mix (${pct(own.usps / (own.usps + own.ups))} USPS)`
            : split.method === "cheapest" || split.source === "cheapest"
              ? " · blended on the cheaper carrier"
              : " · blended at each warehouse's carrier mix")}
      </p>
    </div>
  );
}
