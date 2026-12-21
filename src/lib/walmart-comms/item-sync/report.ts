import { walmartRequest, type WalmartCreds } from "@/lib/walmart-comms/client";

// Walmart's On-Request Reports for the Item report: ask for one, check on it, download it. Generating one takes
// 15–45 minutes, and the status and download calls are limited to 20 an hour each.

export type ReportStatus = "RECEIVED" | "INPROGRESS" | "READY" | "ERROR";
export type ReportRequest = { requestId: string; status: ReportStatus | string; version: string | null; submittedAt: Date | null };

const REPORT_TYPE = "ITEM";
/** A ready report this recent is used rather than asking for a new one. */
export const REUSE_READY_MS = 6 * 3600_000;
/** A report Walmart is still generating, asked for this recently, is waited on rather than asked for again. */
export const REUSE_PENDING_MS = 2 * 3600_000;
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const date = (v: unknown) => {
  const d = typeof v === "string" || typeof v === "number" ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

function toRequest(x: unknown): ReportRequest | null {
  const o = (x ?? {}) as Record<string, unknown>;
  const requestId = str(o.requestId);
  if (!requestId) return null;
  return { requestId, status: str(o.requestStatus) ?? "RECEIVED", version: str(o.reportVersion), submittedAt: date(o.requestSubmissionDate) };
}

/** A recent Item report to use instead of asking for a new one: a ready one first, else one being generated. */
export async function findRecentReport(c: WalmartCreds, version: string, now = new Date()): Promise<ReportRequest | null> {
  const body = await walmartRequest<Record<string, unknown>>(c, "GET", `/v3/reports/reportRequests?reportType=${REPORT_TYPE}`);
  const list = (Array.isArray(body?.requests) ? body.requests : Array.isArray(body?.reportRequests) ? body.reportRequests : []).map(toRequest).filter((r): r is ReportRequest => !!r);
  const fresh = (r: ReportRequest, ms: number) => !!r.submittedAt && now.getTime() - r.submittedAt.getTime() < ms && (!r.version || r.version === version);
  const newest = (rs: ReportRequest[]) => rs.sort((a, b) => b.submittedAt!.getTime() - a.submittedAt!.getTime())[0] ?? null;
  return newest(list.filter((r) => r.status === "READY" && fresh(r, REUSE_READY_MS))) ?? newest(list.filter((r) => (r.status === "RECEIVED" || r.status === "INPROGRESS") && fresh(r, REUSE_PENDING_MS)));
}

export async function requestReport(c: WalmartCreds, version: string): Promise<ReportRequest> {
  const body = await walmartRequest(c, "POST", `/v3/reports/reportRequests?reportType=${REPORT_TYPE}&reportVersion=${encodeURIComponent(version)}`, {});
  const r = toRequest(body);
  if (!r) throw new Error("Walmart didn't return a report request ID.");
  return r;
}

export async function reportStatus(c: WalmartCreds, requestId: string): Promise<ReportRequest> {
  const body = await walmartRequest(c, "GET", `/v3/reports/reportRequests/${encodeURIComponent(requestId)}`);
  return toRequest(body) ?? { requestId, status: "RECEIVED", version: null, submittedAt: null };
}

/** The report file's bytes. The download link is pre-signed: it's fetched without the Walmart token. */
export async function downloadReport(c: WalmartCreds, requestId: string): Promise<Uint8Array> {
  const body = await walmartRequest<Record<string, unknown>>(c, "GET", `/v3/reports/downloadReport?requestId=${encodeURIComponent(requestId)}`);
  const url = str(body?.downloadURL);
  if (!url || !/^https:\/\//i.test(url)) throw new Error("Walmart didn't return a download link for the report.");
  const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok) throw new Error(`Downloading the Item report failed (${res.status} ${res.statusText}).`);
  const size = Number(res.headers.get("content-length") ?? 0);
  if (size > MAX_DOWNLOAD_BYTES) throw new Error("The Item report is larger than 200 MB.");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_DOWNLOAD_BYTES) throw new Error("The Item report is larger than 200 MB.");
  return bytes;
}
