import type { BrandingSettings } from "@/lib/settings";
import { salsifyProductUrl } from "@/lib/salsify";

export function appUrl(path = ""): string {
  const base = (process.env.APP_URL || process.env.AUTH_URL || "http://localhost:8016").replace(/\/$/, "");
  return `${base}${path}`;
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function layout(branding: BrandingSettings, heading: string, bodyHtml: string, cta?: { label: string; url: string }) {
  const logo = branding.hasLogo
    ? `<img src="${esc(appUrl(`/api/branding/logo?v=${branding.logoVersion}`))}" alt="${esc(branding.siteName)}" style="max-height:40px;max-width:200px" />`
    : `<span style="font-size:22px;font-weight:700;color:#ffffff">${esc(branding.siteName)}</span>`;
  return `<!doctype html><html><body style="margin:0;background:#f9fafb;font-family:Segoe UI,Arial,sans-serif;color:#374151">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f9fafb;padding:32px 0"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden">
<tr><td style="background:#111827;padding:20px 32px">${logo}</td></tr>
<tr><td style="padding:32px">
<h1 style="margin:0 0 16px;font-size:20px;color:#111827">${esc(heading)}</h1>
${bodyHtml}
${cta ? `<p style="margin:28px 0"><a href="${esc(cta.url)}" style="background:#2563eb;color:#ffffff;text-decoration:none;padding:10px 20px;border-radius:6px;font-weight:600;font-size:14px;display:inline-block">${esc(cta.label)}</a></p>
<p style="font-size:12px;color:#6b7280">If the button doesn't work, paste this link into your browser:<br><span style="color:#2563eb;word-break:break-all">${esc(cta.url)}</span></p>` : ""}
</td></tr>
<tr><td style="padding:16px 32px;border-top:1px solid #e5e7eb;font-size:12px;color:#9ca3af">${esc(branding.siteName)}</td></tr>
</table></td></tr></table></body></html>`;
}

export function inviteEmail(branding: BrandingSettings, opts: { name: string; inviterName: string; url: string; expiresHours: number }) {
  const subject = `You're invited to ${branding.siteName}`;
  const html = layout(
    branding,
    `Welcome, ${opts.name}`,
    `<p style="font-size:14px;line-height:1.6">${esc(opts.inviterName)} has invited you to <strong>${esc(branding.siteName)}</strong>, our internal tools platform.</p>
<p style="font-size:14px;line-height:1.6">Click below to set your password and activate your account. This link expires in ${opts.expiresHours} hours.</p>`,
    { label: "Accept invitation", url: opts.url },
  );
  return { subject, html };
}

export function resetEmail(branding: BrandingSettings, opts: { name: string; url: string; expiresMinutes: number }) {
  const subject = `Reset your ${branding.siteName} password`;
  const html = layout(
    branding,
    "Password reset",
    `<p style="font-size:14px;line-height:1.6">Hi ${esc(opts.name)}, we received a request to reset your password.</p>
<p style="font-size:14px;line-height:1.6">This link expires in ${opts.expiresMinutes} minutes. If you didn't request it, you can ignore this email.</p>`,
    { label: "Reset password", url: opts.url },
  );
  return { subject, html };
}

export function testEmail(branding: BrandingSettings) {
  return {
    subject: `${branding.siteName}: test email`,
    html: layout(branding, "Email is working", `<p style="font-size:14px;line-height:1.6">Microsoft Graph email delivery is configured correctly.</p>`),
  };
}

export type HeldProduct = { title: string; skus: string[] };

/** Shopify Listing Manager: a live run held products over the store's deletion cap; someone needs to review them. */
export function listingsHeldEmail(
  branding: BrandingSettings,
  opts: { store: string; runAt: string; cap: number; deleted: number; held: number; products: HeldProduct[]; url: string; overviewUrl: string; test?: boolean },
) {
  const n = (v: number) => v.toLocaleString("en-US");
  const plural = (v: number, w: string) => `${n(v)} ${w}${v === 1 ? "" : "s"}`;
  const shown = opts.products.slice(0, 20);
  const rows = shown
    .map((p) => `<tr><td style="padding:4px 12px 4px 0;font-size:13px">${esc(p.title)}</td><td style="padding:4px 0;font-size:13px;color:#6b7280">${esc(p.skus.join(", "))}</td></tr>`)
    .join("");
  const more = opts.products.length > shown.length ? `<p style="font-size:13px;color:#6b7280">…and ${n(opts.products.length - shown.length)} more.</p>` : "";
  const subject = `${opts.test ? "[Test] " : ""}Action needed: ${plural(opts.held, "product")} held on ${opts.store} (deletion cap ${n(opts.cap)})`;
  const html = layout(
    branding,
    "Shopify Listing Manager: products held for review",
    `${opts.test ? `<p style="font-size:13px;line-height:1.6;background:#fef3c7;padding:8px 12px;border-radius:6px">This is a test of the held-products email; the products below are examples.</p>` : ""}
<p style="font-size:14px;line-height:1.6">The live run on <strong>${esc(opts.store)}</strong> (${esc(opts.runAt)}) found more discontinued draft products to delete than the store's limit of ${plural(opts.cap, "deletion")} per run. It deleted ${n(opts.deleted)} and <strong>held ${plural(opts.held, "product")}</strong>, which won't be deleted until someone releases them.</p>
<p style="font-size:14px;line-height:1.6">Please review the held products. If they look right, press <strong>Delete ${n(opts.held)} held</strong> on the run in the tool's Overview (each is checked again first). A sudden large number usually means something changed in Salsify.</p>
${rows ? `<table cellpadding="0" cellspacing="0" style="margin:16px 0"><tr><th align="left" style="font-size:12px;color:#6b7280;padding-right:12px">Product</th><th align="left" style="font-size:12px;color:#6b7280">SKUs</th></tr>${rows}</table>${more}` : ""}
<p style="font-size:13px;line-height:1.6"><a href="${esc(opts.overviewUrl)}" style="color:#2563eb">Open the Overview</a> to release them.</p>`,
    { label: "Review held products", url: opts.url },
  );
  return { subject, html };
}

/** A product the Listing Manager moved to Draft because a variant was priced $0.00. */
export type ZeroPriceProduct = { title: string; zeroSkus: string[]; adminUrl: string };

/** Shopify Listing Manager: active products priced $0.00 that a live run moved to Draft. */
/**
 * Shopify Listing Manager: active products priced $0.00 that a live run moved to Draft. Each $0.00 SKU links to its
 * record in Salsify when the Salsify organization is set.
 */
export function listingsZeroPriceEmail(branding: BrandingSettings, opts: { store: string; runAt: string; products: ZeroPriceProduct[]; url: string; salsifyOrgId?: string | null; test?: boolean }) {
  const n = (v: number) => v.toLocaleString("en-US");
  const count = opts.products.length;
  const shown = opts.products.slice(0, 50);
  const rows = shown
    .map((p) => {
      const skus = p.zeroSkus
        .map((sku) => {
          const url = sku === "(no SKU)" ? null : salsifyProductUrl(opts.salsifyOrgId, sku);
          return url ? `<a href="${esc(url)}" style="color:#b91c1c">${esc(sku)}</a>` : esc(sku);
        })
        .join(", ");
      return `<tr><td style="padding:4px 12px 4px 0;font-size:13px"><a href="${esc(p.adminUrl)}" style="color:#111827">${esc(p.title)}</a></td><td style="padding:4px 0;font-size:13px;color:#b91c1c">${skus}</td></tr>`;
    })
    .join("");
  const more = count > shown.length ? `<p style="font-size:13px;color:#6b7280">…and ${n(count - shown.length)} more.</p>` : "";
  const subject = `${opts.test ? "[Test] " : ""}Action needed: ${n(count)} product${count === 1 ? "" : "s"} priced $0.00 moved to Draft on ${opts.store}`;
  const html = layout(
    branding,
    "Shopify Listing Manager: $0.00 prices",
    `${opts.test ? `<p style="font-size:13px;line-height:1.6;background:#fef3c7;padding:8px 12px;border-radius:6px">This is a test of the $0.00-price email; the products below are examples.</p>` : ""}
<p style="font-size:14px;line-height:1.6">The live run on <strong>${esc(opts.store)}</strong> (${esc(opts.runAt)}) found <strong>${n(count)} active product${count === 1 ? "" : "s"}</strong> with a variant priced <strong>$0.00</strong>, and moved ${count === 1 ? "it" : "them"} to <strong>Draft</strong> so ${count === 1 ? "it" : "they"} can't be sold for free.</p>
<p style="font-size:14px;line-height:1.6">Please set the correct price in Shopify (or in the system that feeds it), then make the product Active again.</p>
<table cellpadding="0" cellspacing="0" style="margin:16px 0"><tr><th align="left" style="font-size:12px;color:#6b7280;padding-right:12px">Product</th><th align="left" style="font-size:12px;color:#6b7280">SKUs at $0.00</th></tr>${rows}</table>${more}
<p style="font-size:12px;line-height:1.6;color:#6b7280">Each product links to it in Shopify admin${salsifyProductUrl(opts.salsifyOrgId, "x") ? ", and each SKU to its record in Salsify" : ""}.</p>`,
    { label: "Open the Log", url: opts.url },
  );
  return { subject, html };
}

/** One automated email in a failure alert: its name, the error (none once it works again), since when, and a link. */
export type AutoEmailAlertItem = { name: string; error?: string; since: string; url: string };

/**
 * Automated Emails (EDI): scheduled checks that failed (first time or a new error), ones still failing (the daily
 * reminder), ones working again, and a check that couldn't run at all. No query results or row data are included.
 */
export function autoEmailAlertEmail(
  branding: BrandingSettings,
  opts: { failing: AutoEmailAlertItem[]; reminders: AutoEmailAlertItem[]; recovered: AutoEmailAlertItem[]; crashed?: string; logUrl: string; test?: boolean },
) {
  const names = (items: AutoEmailAlertItem[]) => {
    const shown = items.slice(0, 3).map((i) => i.name);
    return `${shown.join(", ")}${items.length > shown.length ? ` and ${items.length - shown.length} more` : ""}`;
  };
  const cut = (e: string) => (e.length > 500 ? `${e.slice(0, 500)}…` : e);
  const item = (i: AutoEmailAlertItem, color: string) =>
    `<tr><td style="padding:10px 0;border-top:1px solid #e5e7eb">
<a href="${esc(i.url)}" style="font-size:14px;font-weight:600;color:#111827;text-decoration:none">${esc(i.name)}</a>
<div style="font-size:12px;color:#6b7280;margin-top:2px">${esc(i.since)}</div>
${i.error ? `<div style="font-size:13px;color:${color};margin-top:6px;white-space:pre-wrap;word-break:break-word">${esc(cut(i.error))}</div>` : ""}
</td></tr>`;
  const section = (title: string, items: AutoEmailAlertItem[], color: string, note = "") =>
    items.length
      ? `<h2 style="margin:24px 0 4px;font-size:15px;color:#111827">${esc(title)}</h2>${note ? `<p style="margin:0 0 8px;font-size:13px;color:#6b7280">${note}</p>` : ""}<table width="100%" cellpadding="0" cellspacing="0">${items.map((i) => item(i, color)).join("")}</table>`
      : "";

  const parts: string[] = [];
  if (opts.crashed) parts.push("the scheduled check couldn't run");
  if (opts.failing.length) parts.push(`${opts.failing.length} failing (${names(opts.failing)})`);
  if (opts.reminders.length) parts.push(`still failing: ${names(opts.reminders)}`);
  if (opts.recovered.length) parts.push(`working again: ${names(opts.recovered)}`);
  const subject = `${opts.test ? "[Test] " : ""}Automated Emails: ${parts.join("; ")}`;
  const bad = opts.crashed || opts.failing.length || opts.reminders.length;

  const html = layout(
    branding,
    bad ? "Automated Emails: a scheduled check failed" : "Automated Emails: working again",
    `${opts.test ? `<p style="font-size:13px;line-height:1.6;background:#fef3c7;padding:8px 12px;border-radius:6px">This is a test of the failure alert; the emails and errors below are examples.</p>` : ""}
${opts.crashed ? `<p style="font-size:14px;line-height:1.6">The scheduled check couldn't run, so <strong>no automated emails were checked or sent</strong>:</p><p style="font-size:13px;color:#b91c1c;white-space:pre-wrap;word-break:break-word">${esc(cut(opts.crashed))}</p>` : ""}
${bad ? `<p style="font-size:14px;line-height:1.6">Records that weren't emailed are sent at the next successful check, so nothing is lost while it's fixed. You'll get a reminder once a day while an email keeps failing the same way, and a note when it works again.</p>` : ""}
${section("Failing", opts.failing, "#b91c1c")}
${section("Still failing", opts.reminders, "#b91c1c", "Daily reminder: these have failed the same way since the time shown.")}
${section("Working again", opts.recovered, "#15803d")}`,
    { label: "Open the log", url: opts.logUrl },
  );
  return { subject, html };
}

/** One Walmart Marketplace event in an email: its title, when, its details and a link to it in the tool. */
export type WalmartEmailEvent = { title: string; when: string; details: { label: string; value: string }[]; url: string };
export type WalmartEmailSection = { label: string; events: WalmartEmailEvent[] };

/**
 * Walmart MP Comms Manager: events found by a check (immediate types) or the daily summary (digest types), one section
 * per notification type. Only order references, SKUs, products, reasons and dates; never customer details.
 */
export function walmartEventsEmail(branding: BrandingSettings, opts: { sections: WalmartEmailSection[]; digest?: string; eventsUrl: string; test?: boolean }) {
  const sections = opts.sections.filter((s) => s.events.length);
  const total = sections.reduce((n, s) => n + s.events.length, 0);
  const counts = sections.map((s) => `${s.label} (${s.events.length})`).join(", ");
  const only = total === 1 ? sections[0].events[0] : null;
  const subject = `${opts.test ? "[Test] " : ""}Walmart${opts.digest ? ` daily summary, ${opts.digest}` : ""}: ${only && !opts.digest ? only.title : counts}`;
  const cap = 50;
  const event = (e: WalmartEmailEvent) =>
    `<tr><td style="padding:10px 0;border-top:1px solid #e5e7eb">
<a href="${esc(e.url)}" style="font-size:14px;font-weight:600;color:#111827;text-decoration:none">${esc(e.title)}</a>
<div style="font-size:12px;color:#6b7280;margin-top:2px">${esc(e.when)}</div>
${e.details.length ? `<table cellpadding="0" cellspacing="0" style="margin-top:6px">${e.details.map((d) => `<tr><td style="font-size:13px;color:#6b7280;padding:1px 12px 1px 0;vertical-align:top;white-space:nowrap">${esc(d.label)}</td><td style="font-size:13px;color:#111827;padding:1px 0;word-break:break-word">${esc(d.value.length > 500 ? `${d.value.slice(0, 500)}…` : d.value)}</td></tr>`).join("")}</table>` : ""}
</td></tr>`;
  const body = sections
    .map((s) => {
      const shown = s.events.slice(0, cap);
      const more = s.events.length > shown.length ? `<p style="font-size:13px;color:#6b7280">…and ${s.events.length - shown.length} more in the tool.</p>` : "";
      return `<h2 style="margin:24px 0 4px;font-size:15px;color:#111827">${esc(s.label)} (${s.events.length})</h2><table width="100%" cellpadding="0" cellspacing="0">${shown.map(event).join("")}</table>${more}`;
    })
    .join("");
  const html = layout(
    branding,
    opts.digest ? `Walmart Marketplace: daily summary` : `Walmart Marketplace: ${total === 1 ? "1 new event" : `${total} new events`}`,
    `${opts.test ? `<p style="font-size:13px;line-height:1.6;background:#fef3c7;padding:8px 12px;border-radius:6px">This is a test; the orders and items below are examples.</p>` : ""}
<p style="font-size:14px;line-height:1.6">${opts.digest ? `Everything set to the daily summary since the last one.` : `Found at the latest check of Walmart Marketplace.`} Act on orders in <a href="https://seller.walmart.com/" style="color:#2563eb">Seller Center</a>.</p>
${body}`,
    { label: "Open the events", url: opts.eventsUrl },
  );
  return { subject, html };
}

/** One part of the Walmart tool that is failing (or working again) in a failure alert. */
export type WalmartAlertItem = { name: string; error?: string; since: string };

/** Walmart MP Comms Manager: a check of Walmart's API (or the tool's email) started failing, still fails, or works again. */
export function walmartAlertEmail(branding: BrandingSettings, opts: { failing: WalmartAlertItem[]; reminders: WalmartAlertItem[]; recovered: WalmartAlertItem[]; url: string; test?: boolean }) {
  const cut = (e: string) => (e.length > 500 ? `${e.slice(0, 500)}…` : e);
  const item = (i: WalmartAlertItem, color: string) =>
    `<tr><td style="padding:10px 0;border-top:1px solid #e5e7eb"><div style="font-size:14px;font-weight:600;color:#111827">${esc(i.name)}</div><div style="font-size:12px;color:#6b7280;margin-top:2px">${esc(i.since)}</div>${i.error ? `<div style="font-size:13px;color:${color};margin-top:6px;white-space:pre-wrap;word-break:break-word">${esc(cut(i.error))}</div>` : ""}</td></tr>`;
  const section = (title: string, items: WalmartAlertItem[], color: string) => (items.length ? `<h2 style="margin:24px 0 4px;font-size:15px;color:#111827">${esc(title)}</h2><table width="100%" cellpadding="0" cellspacing="0">${items.map((i) => item(i, color)).join("")}</table>` : "");
  const names = (items: WalmartAlertItem[]) => items.map((i) => i.name).join(", ");
  const parts = [opts.failing.length && `failing: ${names(opts.failing)}`, opts.reminders.length && `still failing: ${names(opts.reminders)}`, opts.recovered.length && `working again: ${names(opts.recovered)}`].filter(Boolean);
  const bad = opts.failing.length + opts.reminders.length > 0;
  const subject = `${opts.test ? "[Test] " : ""}Walmart MP Comms Manager: ${parts.join("; ")}`;
  const html = layout(
    branding,
    bad ? "Walmart notifications: a check is failing" : "Walmart notifications: working again",
    `${opts.test ? `<p style="font-size:13px;line-height:1.6;background:#fef3c7;padding:8px 12px;border-radius:6px">This is a test of the failure alert; the errors below are examples.</p>` : ""}
${bad ? `<p style="font-size:14px;line-height:1.6">While a check fails, Walmart events of that kind aren't found or emailed. Orders and returns are caught up at the next successful check; you'll get a reminder once a day while it keeps failing, and a note when it works again.</p>` : ""}
${section("Failing", opts.failing, "#b91c1c")}
${section("Still failing", opts.reminders, "#b91c1c")}
${section("Working again", opts.recovered, "#15803d")}`,
    { label: "Open the tool", url: opts.url },
  );
  return { subject, html };
}
