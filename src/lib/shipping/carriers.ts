import { decrypt } from "@/lib/crypto";
import type { ShippingRatesSettings } from "@/lib/settings";
import { tierOunces } from "@/lib/shipping/weights";
import { billable, type Dims } from "@/lib/shipping/dims";
import { stateForZip } from "@/lib/shipping/zip-state";
import { outcomeFor, recordApiCall, type ApiCall, type ApiSource } from "@/lib/shipping/api-usage";

// Rate quote providers. "live" calls UPS (Rating API, OAuth) and Endicia (Label Server,
// CalculatePostageRate). "simulated" returns made-up but plausible prices so the tool can be
// used before API credentials exist; every simulated run is labelled as such.

export type QuoteRequest = {
  carrier: "UPS" | "USPS";
  /** GROUND_ADVANTAGE_UZ: USPS Ground Advantage quoted at a USPS zone (zone = the USPS zone), not a UPS zone column. */
  service: "GROUND_COM" | "GROUND_RES" | "GROUND_ADVANTAGE" | "GROUND_ADVANTAGE_UZ";
  origin: string;
  originZip: string;
  destZip: string;
  zone: number;
  weight: number; // lb: a chart tier (USPS sub-pound tiers 0.25/0.5/0.75/0.99) or a product's actual weight
  /** Package size in inches (product quotes); carriers then apply dimensional weight. */
  dims?: Dims | null;
  /** UPS only: quote with this account instead of the warehouse's quoting account (Settings tests). */
  upsAccount?: string;
  /** What asked for the quote, for the API Report (default: a quote run). */
  source?: ApiSource;
};
export type QuoteResult = {
  amount: number;
  listAmount?: number;
  apiZone?: string;
  /** UPS only: true when UPS returned a negotiated (account) rate, false when only the list rate came back. */
  negotiated?: boolean;
  /** Warnings the carrier sent with the price (e.g. why no negotiated rate was returned). */
  alerts?: string[];
  /** UPS only: the weight UPS billed at (lb), by the account's own dimensional rules. */
  billedWeight?: number;
};

const TIMEOUT_MS = 20_000;

/** A carrier failure that may succeed if tried again later (throttling, timeouts, temporary server errors). */
export class CarrierError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function retryAfter(res: Response): number | null {
  const v = res.headers.get("retry-after");
  if (!v) return null;
  const secs = Number(v);
  if (Number.isFinite(secs)) return Math.min(secs * 1000, 120_000);
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.min(Math.max(at - Date.now(), 0), 120_000) : null;
}

/** A live carrier call; each attempt is counted for the API Report (`track`), whatever its outcome. */
async function timedFetch(url: string, init: RequestInit, what: string, track: Omit<ApiCall, "outcome">) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    recordApiCall({ ...track, outcome: outcomeFor(res.status) });
    return res;
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    recordApiCall({ ...track, outcome: e.name === "TimeoutError" ? "throttled" : "error" });
    if (e.name === "TimeoutError") throw new CarrierError(`${what}: no response from ${new URL(url).host} within ${TIMEOUT_MS / 1000}s`, true);
    throw new CarrierError(`${what}: couldn't connect to ${new URL(url).host} (${e.cause?.code ?? e.message})`, true);
  }
}

// ─── Simulated ──────────────────────────────────────────────────────────────

/** Deterministic placeholder prices (NOT real carrier rates). */
export function simulatedQuote(req: QuoteRequest): QuoteResult {
  const b = billable(req.weight, req.dims ?? null);
  const q = req.dims ? { ...req, weight: req.carrier === "UPS" ? b.ups : b.usps } : req;
  const z = q.zone - 2; // 0..6
  if (q.carrier === "USPS") {
    const amount = q.weight < 1 ? 4.6 + q.weight * 3.2 + z * 0.32 : 7.2 + z * 0.9 + (q.weight - 1) * (0.55 + z * 0.22);
    return { amount: round(amount), apiZone: String(q.zone) };
  }
  const base = 9.4 + z * 0.75 + (q.weight - 1) * (0.42 + z * 0.17);
  const amount = base * 1.18 + (q.service === "GROUND_RES" ? 5.6 : 0);
  return { amount: round(amount), listAmount: round(amount * 1.45), apiZone: String(q.zone) };
}

// ─── UPS ────────────────────────────────────────────────────────────────────

/** OAuth tokens per environment + account + app, so each account is quoted with its own credentials. */
const upsTokens = new Map<string, { token: string; expiresAt: number }>();

function upsBase(s: ShippingRatesSettings) {
  if (process.env.UPS_API_BASE) return process.env.UPS_API_BASE; // a stand-in server for tests and docs
  return s.ups.environment === "test" ? "https://wwwcie.ups.com" : "https://onlinetools.ups.com";
}

/** The UPS account used to quote from an origin: the one chosen in Settings, else the first account mapped to it. */
export function upsAccountFor(s: ShippingRatesSettings, origin: string): string | null {
  const chosen = s.upsRatingAccounts?.[origin];
  if (chosen && s.upsAccounts[chosen] === origin) return chosen;
  return Object.entries(s.upsAccounts).find(([, o]) => o === origin)?.[0] ?? null;
}

/** Whether a UPS account has both halves of its own API credentials saved. */
export function upsCredentialStatus(s: ShippingRatesSettings, account: string): "ready" | "missing" {
  const c = s.upsCredentials?.[account];
  return c?.encClientId && c.encClientSecret ? "ready" : "missing";
}

export const missingUpsCredentials = (account: string) => `UPS account ${account} has no API credentials (Settings → UPS accounts → warehouse).`;

const tokenKey = (s: ShippingRatesSettings, account: string) => `${s.ups.environment}:${account}:${s.upsCredentials?.[account]?.encClientId ?? ""}`;

async function upsAccessToken(s: ShippingRatesSettings, account: string, source: ApiSource): Promise<string> {
  const c = s.upsCredentials?.[account];
  if (!c?.encClientId || !c.encClientSecret) throw new Error(missingUpsCredentials(account));
  const key = tokenKey(s, account);
  const cached = upsTokens.get(key);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const res = await timedFetch(
    `${upsBase(s)}/security/v1/oauth/token`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "x-merchant-id": account,
        Authorization: `Basic ${Buffer.from(`${decrypt(c.encClientId)}:${decrypt(c.encClientSecret)}`).toString("base64")}`,
      },
      body: new URLSearchParams({ grant_type: "client_credentials" }),
    },
    "UPS token request",
    { carrier: "UPS", account, source, kind: "token" },
  );
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: string | number; response?: { errors?: { message?: string }[] } };
  if (!res.ok || !body.access_token) throw new Error(`UPS token request failed for account ${account} (${res.status}): ${body.response?.errors?.[0]?.message ?? "no details"}`);
  upsTokens.set(key, { token: body.access_token, expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000 });
  return body.access_token;
}

/** UPS wants a state with the ZIP (required on the ship-from address); it's derived from the ZIP. */
function upsAddress(zip: string) {
  const state = stateForZip(zip);
  return { PostalCode: zip, ...(state ? { StateProvinceCode: state } : {}), CountryCode: "US" };
}

export function buildUpsRateRequest(q: QuoteRequest, account: string) {
  return {
    RateRequest: {
      Request: { RequestOption: "Rate", TransactionReference: { CustomerContext: "tools-portal shipping rates" } },
      Shipment: {
        Shipper: { ShipperNumber: account, Address: upsAddress(q.originZip) },
        ShipFrom: { Address: upsAddress(q.originZip) },
        ShipTo: { Address: { ...upsAddress(q.destZip), ...(q.service === "GROUND_RES" ? { ResidentialAddressIndicator: "Y" } : {}) } },
        Service: { Code: "03", Description: "Ground" },
        ShipmentRatingOptions: { NegotiatedRatesIndicator: "Y" },
        NumOfPieces: "1",
        Package: {
          PackagingType: { Code: "02", Description: "Package" },
          PackageWeight: { UnitOfMeasurement: { Code: "LBS", Description: "Pounds" }, Weight: String(q.weight) },
          ...(q.dims
            ? { Dimensions: { UnitOfMeasurement: { Code: "IN", Description: "Inches" }, Length: inches(q.dims.length), Width: inches(q.dims.width), Height: inches(q.dims.height) } }
            : {}),
        },
      },
    },
  };
}

type Money = { MonetaryValue?: string };
type UpsRated = { TotalCharges?: Money; NegotiatedRateCharges?: { TotalCharge?: Money }; Zone?: string; GuaranteedDelivery?: unknown; BillingWeight?: { UnitOfMeasurement?: { Code?: string }; Weight?: string } };

type UpsAlert = { Code?: string; Description?: string };

export function parseUpsRateResponse(body: unknown): QuoteResult {
  const b = body as {
    RateResponse?: { RatedShipment?: UpsRated | UpsRated[]; Response?: { Alert?: UpsAlert | UpsAlert[] } };
    response?: { errors?: { code?: string; message?: string }[] };
  };
  if (b.response?.errors?.length) throw new Error(`UPS: ${b.response.errors.map((e) => e.message).join("; ")}`);
  const rs = b.RateResponse?.RatedShipment;
  const r = Array.isArray(rs) ? rs[0] : rs;
  const list = Number(r?.TotalCharges?.MonetaryValue);
  const negotiated = Number(r?.NegotiatedRateCharges?.TotalCharge?.MonetaryValue);
  const amount = Number.isFinite(negotiated) && negotiated > 0 ? negotiated : list;
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("UPS returned no price");
  const alertList = b.RateResponse?.Response?.Alert;
  const alerts = (Array.isArray(alertList) ? alertList : alertList ? [alertList] : []).map((a) => `${a.Description ?? "Alert"}${a.Code ? ` (${a.Code})` : ""}`);
  // the weight UPS charged at (its own dimensional divisor for the account), in pounds
  const bw = Number(r?.BillingWeight?.Weight);
  const kg = r?.BillingWeight?.UnitOfMeasurement?.Code === "KGS";
  const billedWeight = Number.isFinite(bw) && bw > 0 ? Math.round((kg ? bw * 2.20462 : bw) * 100) / 100 : undefined;
  return {
    amount: round(amount),
    listAmount: Number.isFinite(list) ? round(list) : undefined,
    ...(billedWeight ? { billedWeight } : {}),
    apiZone: r?.Zone,
    negotiated: Number.isFinite(negotiated) && negotiated > 0,
    alerts,
  };
}

async function upsQuote(s: ShippingRatesSettings, q: QuoteRequest): Promise<QuoteResult> {
  const account = q.upsAccount ?? upsAccountFor(s, q.origin);
  if (!account) throw new Error(`No UPS account is mapped to origin ${q.origin}`);
  const source = q.source ?? "quote_run";
  const token = await upsAccessToken(s, account, source);
  const res = await timedFetch(
    `${upsBase(s)}/api/rating/${encodeURIComponent(s.ups.apiVersion || "v2403")}/Rate`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", transId: crypto.randomUUID().slice(0, 32), transactionSrc: "tools-portal" },
      body: JSON.stringify(buildUpsRateRequest(q, account)),
    },
    "UPS rate request",
    { carrier: "UPS", account, source, kind: "rate" },
  );
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (body as { response?: { errors?: { message?: string }[] } }).response?.errors?.map((e) => e.message).join("; ");
    if (res.status === 401) upsTokens.delete(tokenKey(s, account)); // expired or revoked token: get a new one on the retry
    const text = `UPS rate request failed (${res.status}${res.status === 429 ? " too many requests" : ""}, account ${account})${msg ? `: ${msg}` : ""}`;
    throw new CarrierError(text, RETRY_STATUSES.has(res.status) || res.status === 401, retryAfter(res));
  }
  return parseUpsRateResponse(body);
}

// ─── Endicia (USPS) ─────────────────────────────────────────────────────────

const xmlEscape = (v: string) => v.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);

export function buildEndiciaRateRequest(s: ShippingRatesSettings, passPhrase: string, q: QuoteRequest): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <CalculatePostageRate xmlns="www.envmgr.com/LabelService">
      <PostageRateRequest ResponseVersion="0">
        <RequesterID>${xmlEscape(s.endicia.requesterId)}</RequesterID>
        <CertifiedIntermediary>
          <AccountID>${xmlEscape(s.endicia.accountId)}</AccountID>
          <PassPhrase>${xmlEscape(passPhrase)}</PassPhrase>
        </CertifiedIntermediary>
        <MailClass>GroundAdvantage</MailClass>
        <WeightOz>${tierOunces(q.weight)}</WeightOz>
        <MailpieceShape>Parcel</MailpieceShape>${
          q.dims
            ? `
        <MailpieceDimensions><Length>${inches(q.dims.length)}</Length><Width>${inches(q.dims.width)}</Width><Height>${inches(q.dims.height)}</Height></MailpieceDimensions>`
            : ""
        }
        <FromPostalCode>${xmlEscape(q.originZip)}</FromPostalCode>
        <ToPostalCode>${xmlEscape(q.destZip)}</ToPostalCode>
      </PostageRateRequest>
    </CalculatePostageRate>
  </soap:Body>
</soap:Envelope>`;
}

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}[^>]*>([^<]*)</${name}>`))?.[1]?.trim();

export function parseEndiciaRateResponse(xml: string): QuoteResult {
  const status = tag(xml, "Status");
  if (status && status !== "0") throw new Error(`Endicia error ${status}: ${tag(xml, "ErrorMessage") ?? "no message"}`);
  const fault = tag(xml, "faultstring");
  if (fault) throw new Error(`Endicia: ${fault}`);
  const total = xml.match(/<PostagePrice[^>]*TotalAmount="([\d.]+)"/)?.[1];
  const amount = Number(total ?? tag(xml, "Rate"));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Endicia returned no price");
  return { amount: round(amount), apiZone: tag(xml, "Zone") };
}

async function endiciaQuote(s: ShippingRatesSettings, q: QuoteRequest): Promise<QuoteResult> {
  if (!s.endicia.requesterId || !s.endicia.accountId || !s.endicia.encPassPhrase) throw new Error("Endicia requester ID, account ID and pass phrase aren't set (tool Settings → Endicia)");
  const res = await timedFetch(
    s.endicia.endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '"www.envmgr.com/LabelService/CalculatePostageRate"' },
      body: buildEndiciaRateRequest(s, decrypt(s.endicia.encPassPhrase), q),
    },
    "Endicia rate request",
    { carrier: "USPS", account: s.endicia.accountId, source: q.source ?? "quote_run", kind: "rate" },
  );
  const xml = await res.text();
  if (!res.ok && !xml.includes("<Status>")) throw new CarrierError(`Endicia rate request failed (${res.status})`, RETRY_STATUSES.has(res.status), retryAfter(res));
  return parseEndiciaRateResponse(xml);
}

export async function getQuote(s: ShippingRatesSettings, mode: "simulated" | "live", q: QuoteRequest): Promise<QuoteResult> {
  if (mode === "simulated") return simulatedQuote(q);
  return q.carrier === "UPS" ? upsQuote(s, q) : endiciaQuote(s, q);
}

/**
 * Per-carrier pacing shared by every worker in a batch of quotes.
 * - pauseUntil: after a throttled/failed call, nobody calls that carrier again until this time.
 * - interval: minimum gap between calls. It grows by half each time the carrier starts throttling us
 *   (one step per throttling episode, however many calls were turned away in it; up to 1 s) and shrinks
 *   by 10% with every success, so a run backs off briefly and is soon back to full speed.
 * - nextAt: the next free call slot.
 */
export type ThrottleGate = Record<string, { pauseUntil: number; interval: number; nextAt: number }>;

const MAX_ATTEMPTS = 8;
/** Waits before retries 1–7 (about 3 minutes in all) unless the carrier sends Retry-After. */
const RETRY_DELAYS_MS = [1_000, 3_000, 8_000, 15_000, 30_000, 60_000, 60_000];
const MAX_INTERVAL_MS = 1_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** getQuote with pacing and automatic retries on retryable failures (throttling, timeouts, temporary errors). */
export async function getQuoteWithRetry(s: ShippingRatesSettings, mode: "simulated" | "live", q: QuoteRequest, gate: ThrottleGate = {}, wait: (ms: number) => Promise<unknown> = sleep): Promise<QuoteResult> {
  const g = (gate[q.carrier] ??= { pauseUntil: 0, interval: 0, nextAt: 0 });
  for (let attempt = 1; ; attempt++) {
    const pause = g.pauseUntil - Date.now();
    if (pause > 0) await wait(pause);
    if (g.interval > 0) {
      const slot = Math.max(Date.now(), g.nextAt);
      g.nextAt = slot + g.interval;
      if (slot > Date.now()) await wait(slot - Date.now());
    }
    try {
      const r = await getQuote(s, mode, q);
      g.interval = g.interval > 25 ? Math.round(g.interval * 0.9) : 0;
      return r;
    } catch (err) {
      if (!(err instanceof CarrierError) || !err.retryable || attempt >= MAX_ATTEMPTS) {
        if (err instanceof CarrierError && err.retryable) throw new Error(`${err.message} (gave up after ${MAX_ATTEMPTS} tries)`);
        throw err;
      }
      const delay = err.retryAfterMs ?? RETRY_DELAYS_MS[attempt - 1];
      const newEpisode = Date.now() >= g.pauseUntil; // other workers turned away in the same burst don't compound it
      g.pauseUntil = Math.max(g.pauseUntil, Date.now() + delay);
      if (newEpisode) g.interval = Math.min(MAX_INTERVAL_MS, g.interval ? Math.round(g.interval * 1.5) : 100);
    }
  }
}

const inches = (n: number) => String(Math.round(n * 100) / 100);

function round(n: number) {
  return Math.round(n * 100) / 100;
}
