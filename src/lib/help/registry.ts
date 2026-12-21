import { toolSettingsPermission, type Permission } from "@/lib/permissions";

// Help & Docs: every doc, where it's filed, and who may read it. Content lives in
// src/content/help/<slug>.md and screenshots in src/content/help/images/<slug>/ (never public).

export type DocAudience =
  | { everyone: true }
  | { tool: string } // anyone who can use the tool
  | { toolManager: string } // the tool's "manage tool settings" permission (and Super Admins)
  | { permission: Permission }; // an admin permission

export type HelpDoc = {
  slug: string;
  title: string;
  summary: string;
  section: "start" | "tools" | "admin";
  /** Tool the doc belongs to (for grouping and the tool's Help link). */
  toolSlug?: string;
  audience: DocAudience;
  updated: string; // YYYY-MM-DD
};

export const HELP_DOCS: HelpDoc[] = [
  { slug: "getting-started", title: "Getting started", summary: "Signing in, the dashboard, the sidebar and your profile (password and Salsify key).", section: "start", audience: { everyone: true }, updated: "2026-11-24" },

  { slug: "shopify-discounts", title: "Shopify Discount Code Generator: SOP", summary: "Create discount codes on our Shopify stores and check the discount log.", section: "tools", toolSlug: "shopify-discounts", audience: { tool: "shopify-discounts" }, updated: "2026-11-19" },
  { slug: "shopify-discounts-admin", title: "Shopify Discount Code Generator: stores & form settings", summary: "Connect stores, and preset or lock the New discount form for everyone else.", section: "tools", toolSlug: "shopify-discounts", audience: { toolManager: "shopify-discounts" }, updated: "2026-11-19" },

  { slug: "shopify-listings", title: "Shopify Listing Manager: guide", summary: "What the tool changes and when, preview and live, the deletion cap and held products, the Log and the exclusion list.", section: "tools", toolSlug: "shopify-listings", audience: { tool: "shopify-listings" }, updated: "2026-12-03" },
  { slug: "shopify-listings-admin", title: "Shopify Listing Manager: settings", summary: "Connect stores (and the Shopify app scopes), choose sales channels, go from preview to live, the schedule and Salsify.", section: "tools", toolSlug: "shopify-listings", audience: { toolManager: "shopify-listings" }, updated: "2026-12-03" },

  { slug: "shipping-rates", title: "Shipping Rates Generator: guide", summary: "Analysis, product quotes, the Products list, the Carrier choice report, cost reports and quote runs.", section: "tools", toolSlug: "shipping-rates", audience: { tool: "shipping-rates" }, updated: "2026-12-02" },
  { slug: "shipping-rates-methodology", title: "Shipping Rates Generator: methodology & calculations", summary: "How every number is worked out: billable weight, the rate chart, cutoffs, accuracy, the blended cost and warehouse split, the reality check and carrier choice per package, the API Report.", section: "tools", toolSlug: "shipping-rates", audience: { tool: "shipping-rates" }, updated: "2026-12-02" },
  { slug: "shipping-rates-blended-cost", title: "Shipping Rates Generator: how the blended cost is calculated", summary: "A step-by-step walkthrough for decision makers: the data, each input, a worked example, how it's checked against what we paid, and its known limits.", section: "tools", toolSlug: "shipping-rates", audience: { tool: "shipping-rates" }, updated: "2026-12-02" },
  { slug: "shipping-rates-admin", title: "Shipping Rates Generator: settings", summary: "Warehouses, UPS accounts, UPS/Endicia/Salsify/Mango connections and schedules.", section: "tools", toolSlug: "shipping-rates", audience: { toolManager: "shipping-rates" }, updated: "2026-12-02" },

  { slug: "packaging-configurator", title: "Packaging Configurator: guide", summary: "Find the best packaging for parts, scanned UPCs or a typed-in size; push a chosen packaging to Salsify; pack many orders at once; the Products list and the report.", section: "tools", toolSlug: "packaging-configurator", audience: { tool: "packaging-configurator" }, updated: "2026-11-24" },
  { slug: "packaging-configurator-methodology", title: "Packaging Configurator: methodology & calculations", summary: "How fits, mailers, folding, DIM and billed weight, shipping methods, LTL, the report (including how products ship today) and the Salsify push are worked out.", section: "tools", toolSlug: "packaging-configurator", audience: { tool: "packaging-configurator" }, updated: "2026-11-24" },
  { slug: "packaging-configurator-walkthrough", title: "Packaging Configurator: how the packaging and shipping weight are calculated", summary: "A step-by-step walkthrough for decision makers: fit, ranking, sealed size, the three weights, pricing, a worked example, what goes to Salsify and how the report checks it.", section: "tools", toolSlug: "packaging-configurator", audience: { tool: "packaging-configurator" }, updated: "2026-11-25" },
  { slug: "packaging-configurator-admin", title: "Packaging Configurator: settings", summary: "Packaging, shipping methods and rate cards, fit rules, the Salsify list, and the sync, report and push.", section: "tools", toolSlug: "packaging-configurator", audience: { toolManager: "packaging-configurator" }, updated: "2026-11-24" },

  { slug: "auto-emails-log", title: "Automated Emails (EDI): reading the email log", summary: "See what was sent to partners, what failed and why.", section: "tools", toolSlug: "auto-emails", audience: { tool: "auto-emails" }, updated: "2026-11-19" },
  { slug: "auto-emails-admin", title: "Automated Emails (EDI): EDI Admin SOP", summary: "Set up the module, build and test automated emails, monitor them and troubleshoot failures.", section: "tools", toolSlug: "auto-emails", audience: { toolManager: "auto-emails" }, updated: "2026-11-19" },

  { slug: "walmart-comms", title: "Walmart MP Comms Manager: guide", summary: "Which Walmart Marketplace events are emailed and when, the Overview and the Events tab, and what's stored.", section: "tools", toolSlug: "walmart-comms", audience: { tool: "walmart-comms" }, updated: "2026-12-09" },
  { slug: "walmart-comms-admin", title: "Walmart MP Comms Manager: settings", summary: "Walmart API keys, the email sender, notification types and recipients, the schedule and failure alerts.", section: "tools", toolSlug: "walmart-comms", audience: { toolManager: "walmart-comms" }, updated: "2026-12-09" },

  { slug: "salsify-tasks", title: "Salsify Task Manager: guide", summary: "Translations: which products and properties are translated into French and Spanish (and how a blank Translation Language is filled in), when a value is translated or kept, runs and the Log.", section: "tools", toolSlug: "salsify-tasks", audience: { tool: "salsify-tasks" }, updated: "2026-12-18" },
  { slug: "salsify-tasks-admin", title: "Salsify Task Manager: settings", summary: "The Salsify organization and key, the properties and languages, the schedule, Test translation and Google Translate's limits.", section: "tools", toolSlug: "salsify-tasks", audience: { toolManager: "salsify-tasks" }, updated: "2026-12-18" },

  { slug: "admin-users", title: "Users", summary: "Invite people, reset access, disable or delete accounts, per-user tool access.", section: "admin", audience: { permission: "admin.users" }, updated: "2026-11-19" },
  { slug: "admin-roles", title: "Roles & permissions", summary: "What roles grant, tool access and each tool's 'manage tool settings' permission.", section: "admin", audience: { permission: "admin.roles" }, updated: "2026-11-19" },
  { slug: "admin-tools", title: "Tools", summary: "Rename, describe, turn tools on or off.", section: "admin", audience: { permission: "admin.tools" }, updated: "2026-11-19" },
  { slug: "admin-access-log", title: "Access log", summary: "Who did what and when: sign-ins, changes and denied access.", section: "admin", audience: { permission: "admin.audit" }, updated: "2026-11-19" },
  { slug: "admin-backups", title: "Backup & restore", summary: "Backups, schedules, downloads and restoring.", section: "admin", audience: { permission: "admin.backup" }, updated: "2026-11-19" },
  { slug: "admin-settings", title: "Platform settings", summary: "Branding, invitation email (Microsoft Graph), sign-in security and the backup schedule.", section: "admin", audience: { permission: "admin.settings" }, updated: "2026-11-19" },
];

export const SECTION_TITLES: Record<HelpDoc["section"], string> = { start: "Getting started", tools: "Your tools", admin: "Administration" };

export const docBySlug = (slug: string) => HELP_DOCS.find((d) => d.slug === slug);

/** The permission a tool-manager doc needs. */
export const managerPermission = (toolSlug: string) => toolSettingsPermission(toolSlug);
