import { randomUUID } from "node:crypto";
import { decrypt } from "@/lib/crypto";
import type { WalmartCommsSettings } from "@/lib/settings";

// Walmart Marketplace API (US): client-credentials token (15 minutes), the WM_* headers every call needs, retries on
// rate limits and server errors, and cursor paging. WALMART_API_BASE points tests and the demo at a stand-in server.

const BASE = () => process.env.WALMART_API_BASE?.replace(/\/$/, "") || "https://marketplace.walmartapis.com";
const RETRY_MS = () => Number(process.env.WALMART_RETRY_MS ?? 2000);
const TIMEOUT_MS = 30_000;
const SVC_NAME = "Walmart Marketplace";

export type WalmartCreds = { clientId: string; clientSecret: string };

export class WalmartNotConfiguredError extends Error {
  constructor() {
    super("The Walmart API keys aren't set (Settings → Walmart API).");
  }
}

export function walmartCreds(s: Pick<WalmartCommsSettings, "api">): WalmartCreds {
  if (!s.api.encClientId || !s.api.encClientSecret) throw new WalmartNotConfiguredError();
  return { clientId: decrypt(s.api.encClientId), clientSecret: decrypt(s.api.encClientSecret) };
}

const tokens = new Map<string, { token: string; expiresAt: number }>();
export const clearWalmartTokenCache = () => tokens.clear();

const basic = (c: WalmartCreds) => `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type WalmartErrorBody = { errors?: { code?: string; description?: string; info?: string }[] | { error?: { code?: string; description?: string; info?: string }[] }; error?: { description?: string; info?: string }[] | string; error_description?: string; message?: string };

/** "401 Unauthorized: Invalid client credentials" from Walmart's error shapes. */
export function describeWalmartError(what: string, status: number, statusText: string, body: unknown): string {
  const b = (body ?? {}) as WalmartErrorBody;
  const list = Array.isArray(b.errors) ? b.errors : Array.isArray(b.errors?.error) ? b.errors.error : Array.isArray(b.error) ? b.error : [];
  const detail = list.map((e) => e.description || e.info || ("code" in e ? e.code : "")).filter(Boolean).join("; ") || b.error_description || (typeof b.error === "string" ? b.error : "") || b.message || "no details returned";
  const hint = status === 401 ? " Check the Client ID and Client Secret (Settings → Walmart API)." : status === 403 ? " The API keys don't have access to this API; check their permissions in Walmart's Developer Portal." : "";
  return `${what} failed (${status}${statusText ? ` ${statusText}` : ""}): ${detail}.${hint}`;
}

async function timedFetch(url: string, init: RequestInit, what: string): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    const host = new URL(url).host;
    if (e.name === "TimeoutError" || e.name === "AbortError") throw new Error(`${what}: no response from ${host} within ${TIMEOUT_MS / 1000} seconds.`);
    throw new Error(`${what}: couldn't connect to ${host} (${e.cause?.code ?? e.cause?.message ?? e.message}). Check this server's network, firewall or proxy.`);
  }
}

const readJson = async (res: Response) => {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { message: text.slice(0, 300) };
  }
};

export async function getWalmartToken(c: WalmartCreds, force = false): Promise<string> {
  const key = `${c.clientId}:${c.clientSecret.length}`;
  const cached = tokens.get(key);
  if (!force && cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const res = await timedFetch(
    `${BASE()}/v3/token`,
    {
      method: "POST",
      headers: { Authorization: basic(c), "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "WM_SVC.NAME": SVC_NAME, "WM_QOS.CORRELATION_ID": randomUUID() },
      body: new URLSearchParams({ grant_type: "client_credentials" }),
    },
    "Walmart token request",
  );
  const body = (await readJson(res)) as { access_token?: string; expires_in?: number };
  if (!res.ok || !body.access_token) throw new Error(describeWalmartError("Walmart token request", res.status, res.statusText, body));
  tokens.set(key, { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 900) * 1000 });
  return body.access_token;
}

/** One API call. Retries twice on 429 and 5xx, and once with a fresh token on 401. */
export async function walmartRequest<T = unknown>(c: WalmartCreds, method: "GET" | "POST" | "DELETE", pathAndQuery: string, json?: unknown): Promise<T> {
  const what = `Walmart ${method} ${pathAndQuery.split("?")[0]}`;
  let refreshed = false;
  let forceToken = false;
  for (let attempt = 0; ; attempt++) {
    const token = await getWalmartToken(c, forceToken);
    forceToken = false;
    const res = await timedFetch(
      `${BASE()}${pathAndQuery}`,
      {
        method,
        headers: {
          Authorization: basic(c),
          "WM_SEC.ACCESS_TOKEN": token,
          "WM_SVC.NAME": SVC_NAME,
          "WM_QOS.CORRELATION_ID": randomUUID(),
          Accept: "application/json",
          ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: json !== undefined ? JSON.stringify(json) : undefined,
      },
      what,
    );
    if (res.ok) return (await readJson(res)) as T;
    const body = await readJson(res);
    if (res.status === 401 && !refreshed) {
      refreshed = forceToken = true;
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await sleep(RETRY_MS() * (attempt + 1) * (res.status === 429 ? 3 : 1));
      continue;
    }
    throw Object.assign(new Error(describeWalmartError(what, res.status, res.statusText, body)), { status: res.status });
  }
}

const qs = (params: Record<string, string | number | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  return q.size ? `?${q}` : "";
};

/**
 * Every page of a GET list. `pick` returns a page's rows and its next cursor; a cursor starting with "?" is the next
 * page's query string (orders, returns), otherwise it's passed as `nextCursor`. Stops after `maxPages`.
 */
export async function walmartPaged<R>(c: WalmartCreds, path: string, params: Record<string, string | number | undefined>, pick: (body: unknown) => { rows: R[]; next: string | null | undefined }, maxPages = 50): Promise<{ rows: R[]; truncated: boolean }> {
  const rows: R[] = [];
  let url = `${path}${qs(params)}`;
  for (let page = 0; page < maxPages; page++) {
    const p = pick(await walmartRequest(c, "GET", url));
    rows.push(...p.rows);
    if (!p.next || !p.rows.length) return { rows, truncated: false };
    // A query-string cursor wins, but our filters it leaves out are kept: the returns cursor is only
    // "?sellerId=…&limit=…&offset=…", and Walmart rejects page 2 without the date filter.
    url = p.next.startsWith("?") ? `${path}${qs({ ...params, ...Object.fromEntries(new URLSearchParams(p.next)) })}` : `${path}${qs({ ...params, nextCursor: p.next })}`;
  }
  return { rows, truncated: true };
}

/** Walmart dates: epoch (seconds or ms), or an ISO string. */
export function walmartDate(v: unknown): Date | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" || /^\d+$/.test(String(v))) {
    const n = Number(v);
    return new Date(n < 1e12 ? n * 1000 : n);
  }
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}
