import { describe, expect, it } from "vitest";
import { buildGraphMailMessage } from "@/lib/graph-mail";
import { listingsHeldEmail, listingsZeroPriceEmail } from "@/lib/email-templates";
import { listingsSettingsSchema, notifyTestSchema } from "@/lib/shopify-listings/schemas";
import { SETTING_DEFAULTS } from "@/lib/settings";

const branding = SETTING_DEFAULTS.branding;
const opts = { store: "Main <store>", runAt: "Dec 4, 2026, 3:00 AM Pacific", cap: 25, deleted: 25, held: 30, url: "https://portal/tools/shopify-listings/log?run=r1&status=HELD_CAP", overviewUrl: "https://portal/tools/shopify-listings" };

describe("held-products email", () => {
  it("Graph gets a reply-to only when one is set", () => {
    const cfg = { senderAddress: "portal@x.com", senderName: "Portal" };
    const m = buildGraphMailMessage(cfg, { to: [{ email: "a@x.com" }], replyTo: [{ email: "r@x.com" }], subject: "S", html: "" });
    expect(m.message.replyTo).toEqual([{ emailAddress: { address: "r@x.com" } }]);
    expect(buildGraphMailMessage(cfg, { to: [{ email: "a@x.com" }], subject: "S", html: "" }).message).not.toHaveProperty("replyTo");
  });

  it("names the store and cap, links to the run's held products and lists at most 20", () => {
    const products = Array.from({ length: 30 }, (_, i) => ({ title: `Product ${i + 1}`, skus: [`SKU-${i + 1}`] }));
    const { subject, html } = listingsHeldEmail(branding, { ...opts, products });
    expect(subject).toBe("Action needed: 30 products held on Main <store> (deletion cap 25)");
    expect(html).toContain('href="https://portal/tools/shopify-listings/log?run=r1&amp;status=HELD_CAP"');
    expect(html).toContain("Main &lt;store&gt;");
    expect(html).toContain("Product 20");
    expect(html).not.toContain("Product 21<");
    expect(html).toContain("…and 10 more.");
    expect(listingsHeldEmail(branding, { ...opts, held: 1, products: products.slice(0, 1), test: true }).subject).toBe("[Test] Action needed: 1 product held on Main <store> (deletion cap 25)");
  });

  it("validates the recipients", () => {
    const base = SETTING_DEFAULTS.shopifyListings;
    expect(base.notify).toEqual({ enabled: true, zeroPrice: true, to: ["ecommerce@jsproducts.com"], replyTo: "jbrulotte@jsproducts.com" });
    expect(listingsSettingsSchema.safeParse(base).success).toBe(true);
    expect(listingsSettingsSchema.safeParse({ ...base, notify: { enabled: true, to: [], replyTo: "" } }).success).toBe(false);
    expect(listingsSettingsSchema.safeParse({ ...base, notify: { enabled: false, zeroPrice: true, to: [], replyTo: "" } }).success).toBe(false);
    expect(listingsSettingsSchema.safeParse({ ...base, notify: { enabled: false, zeroPrice: false, to: [], replyTo: "" } }).success).toBe(true);
    // settings saved before the $0.00 email existed: it's on
    expect(listingsSettingsSchema.parse({ ...base, notify: { enabled: false, to: ["a@x.com"], replyTo: "" } }).notify.zeroPrice).toBe(true);
    expect(listingsSettingsSchema.safeParse({ ...base, notify: { enabled: true, to: ["not-an-email"], replyTo: "" } }).success).toBe(false);
    expect(notifyTestSchema.safeParse({ to: ["A@X.com "], replyTo: "" })).toMatchObject({ success: true, data: { kind: "held", to: ["a@x.com"] } });
    expect(notifyTestSchema.safeParse({ kind: "zeroPrice", to: ["a@x.com"], replyTo: "" })).toMatchObject({ success: true, data: { kind: "zeroPrice" } });
    expect(notifyTestSchema.safeParse({ to: [], replyTo: "" }).success).toBe(false);
  });

});

describe("$0.00-price email", () => {
  it("names the store, lists each product with its $0.00 SKUs and admin link, and links to the run's log", () => {
    const products = [{ title: "Free <thing>", zeroSkus: ["Z1", "Z2"], adminUrl: "https://s.myshopify.com/admin/products/10" }];
    const { subject, html } = listingsZeroPriceEmail(branding, { store: "Main", runAt: "Dec 17, 2026, 3:00 AM Pacific", products, url: "https://portal/tools/shopify-listings/log?run=r1&status=ZERO_PRICE" });
    expect(subject).toBe("Action needed: 1 product priced $0.00 moved to Draft on Main");
    expect(html).toContain("Free &lt;thing&gt;");
    expect(html).toContain("Z1, Z2");
    expect(html).toContain('href="https://s.myshopify.com/admin/products/10"');
    expect(html).toContain('href="https://portal/tools/shopify-listings/log?run=r1&amp;status=ZERO_PRICE"');
    expect(html).not.toContain("app.salsify.com"); // no organization: SKUs aren't linked
    const linked = listingsZeroPriceEmail(branding, { store: "Main", runAt: "x", products: [{ ...products[0], zeroSkus: ["Z 1", "(no SKU)"] }], url: "u", salsifyOrgId: "s-123" }).html;
    expect(linked).toContain('href="https://app.salsify.com/app/orgs/s-123/products/Z%201"');
    expect(linked).toContain(">Z 1</a>, (no SKU)<"); // nothing to link to
    expect(linked).toContain("each SKU to its record in Salsify");
    expect(listingsZeroPriceEmail(branding, { store: "Main", runAt: "x", products: [...products, ...products], url: "u", test: true }).subject).toBe("[Test] Action needed: 2 products priced $0.00 moved to Draft on Main");
  });
});
