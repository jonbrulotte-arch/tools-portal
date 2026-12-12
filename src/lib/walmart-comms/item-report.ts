import type { WalmartCreds } from "@/lib/walmart-comms/client";
import { downloadReport, findRecentReport, reportStatus, requestReport } from "@/lib/walmart-comms/item-sync/report";
import { readItemReport, reportText, type ItemRow } from "@/lib/walmart-comms/item-sync/plan";

// Walmart's Item report for the tools that read it (Item ID Sync, SKU Clean Up): a recent one when Walmart has one
// (also one still being made, so two tools running at once share it), else a new request, waited on.

/** How often Walmart is asked whether the report is ready (its limit is 20 an hour). */
export const POLL_MS = 5 * 60 * 1000;
/** How long a run waits for Walmart's report before giving up. */
export const REPORT_WAIT_MS = 2 * 3600_000;

/** Thrown by `touch` when the run was ended from outside (stopped while waiting): nothing more to record. */
export class ReportWaitEnded extends Error {}

type Wait = (ms: number) => Promise<unknown>;
/** Records the wait on the run (and keeps it from looking stalled); throws ReportWaitEnded when the run has ended. */
export type Touch = (data: { phase?: string; progress?: string | null; reportRequestId?: string }) => Promise<void>;

/** Waits for Walmart's Item report (a recent one, the one given, or a new request) and returns its rows. */
export async function waitForItemReport(creds: WalmartCreds, version: string, wait: Wait, requestId: string | null, touch: Touch): Promise<ItemRow[]> {
  let status: string;
  let requestedAt: Date;
  if (requestId) {
    const r = await reportStatus(creds, requestId);
    status = r.status;
    requestedAt = r.submittedAt ?? new Date();
  } else {
    const recent = await findRecentReport(creds, version);
    const r = recent ?? (await requestReport(creds, version));
    requestId = r.requestId;
    status = r.status;
    requestedAt = r.submittedAt ?? new Date();
  }
  const at = requestedAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" });
  await touch({ reportRequestId: requestId, phase: "Waiting for Walmart's Item report", progress: `requested ${at} Pacific; it usually takes 15–45 minutes` });
  const deadline = requestedAt.getTime() + REPORT_WAIT_MS;
  while (status !== "READY") {
    if (status === "ERROR") throw new Error("Walmart couldn't generate the Item report (it reported an error). Try again later, or upload a report from Seller Center.");
    if (Date.now() > deadline) throw new Error("Walmart's Item report wasn't ready after 2 hours. Try again later, or upload a report from Seller Center.");
    await wait(POLL_MS);
    await touch({});
    status = (await reportStatus(creds, requestId)).status;
  }
  await touch({ phase: "Downloading the Item report", progress: null });
  return readItemReport(await reportText(await downloadReport(creds, requestId))).rows;
}
