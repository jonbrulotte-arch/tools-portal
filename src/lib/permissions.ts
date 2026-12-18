import { TOOL_REGISTRY } from "@/lib/tools/registry";

// Central permission catalogue. Admin permissions gate admin modules;
// tool permissions are optional extra capabilities inside a tool (tool *access*
// itself is managed separately through RoleToolAccess / UserToolAccess).

export const ADMIN_PERMISSIONS = [
  { key: "admin.users", label: "Manage users", description: "Invite, edit, disable and delete users; set per-user tool access." },
  { key: "admin.roles", label: "Manage roles & permissions", description: "Create roles and assign permissions and tool access to them." },
  { key: "admin.tools", label: "Manage tools", description: "Edit tool names, descriptions and enable/disable tools." },
  { key: "admin.audit", label: "View access log", description: "View and export the platform activity log." },
  { key: "admin.backup", label: "Backup & restore", description: "Create, download and restore full platform backups." },
  { key: "admin.settings", label: "Platform settings", description: "Branding, email (MS Graph), security and backup schedule." },
] as const;

export type ToolPermission = `tool.${string}.${string}`;
export type ToolPermissionInfo = { key: ToolPermission; tool: string; label: string; description: string };

/** The per-tool "manage tool settings" permission (generated for every registered tool). */
export function toolSettingsPermission(slug: string): ToolPermission {
  return `tool.${slug}.settings`;
}

// Tool-specific capabilities beyond basic access. Every tool automatically gets
// "<tool>: manage tool settings"; extra ones are listed per tool below.
const EXTRA_TOOL_PERMISSIONS: ToolPermissionInfo[] = [
  {
    key: "tool.salsify-tasks.run",
    tool: "salsify-tasks",
    label: "Salsify Task Manager: run now",
    description: "Start and stop a Translations run (which writes translated values to Salsify).",
  },
  {
    key: "tool.shopify-listings.run",
    tool: "shopify-listings",
    label: "Shopify Listing Manager: run now",
    description: "Start a preview or live run for a store, and delete the products a run held back because of the deletion cap.",
  },
  {
    key: "tool.shopify-listings.exclusions",
    tool: "shopify-listings",
    label: "Shopify Listing Manager: manage exclusions",
    description: "Add, import and remove SKUs on the exclusion list (the tool never touches a product with one of them).",
  },
  {
    key: "tool.walmart-comms.run",
    tool: "walmart-comms",
    label: "Walmart MP Comms Manager: check now & resend",
    description: "Run a check of Walmart's API now, and resend an event's email.",
  },
  {
    key: "tool.shopify-discounts.view-all",
    tool: "shopify-discounts",
    label: "Shopify: view all discounts",
    description: "See discounts created by every user (otherwise users see only their own).",
  },
  {
    key: "tool.shipping-rates.run",
    tool: "shipping-rates",
    label: "Shipping Rates Generator: run reports & pull data",
    description: "Start, retry and stop quote runs and Products runs, upload cost reports or import them from Mango (and delete them), and import stock from Mango.",
  },
  {
    key: "tool.packaging-configurator.run",
    tool: "packaging-configurator",
    label: "Packaging Configurator: run the sync & report",
    description: "Sync products from Salsify (or stop a sync) and re-run the packaging report, from the Report tab.",
  },
  {
    key: "tool.packaging-configurator.packaging",
    tool: "packaging-configurator",
    label: "Packaging Configurator: manage packaging",
    description: "On the Packaging tab, add, edit, import and delete packaging options.",
  },
  {
    key: "tool.packaging-configurator.catalog",
    tool: "packaging-configurator",
    label: "Packaging Configurator: manage shipping methods & rate cards",
    description: "On the Shipping methods tab, add, edit and delete shipping methods, and edit and import their rate cards.",
  },
  {
    key: "tool.packaging-configurator.push-choice",
    tool: "packaging-configurator",
    label: "Packaging Configurator: push a chosen packaging to Salsify",
    description: "In the Configurator, pick a packaging option for a product and write its shipping size and weight to Salsify (kept until returned to automatic).",
  },
];

export const TOOL_PERMISSIONS: ToolPermissionInfo[] = TOOL_REGISTRY.flatMap((t) => [
  {
    key: toolSettingsPermission(t.slug),
    tool: t.slug,
    label: `${t.name}: manage tool settings`,
    description: t.settingsDescription ?? "Change this tool's settings and configuration.",
  },
  ...EXTRA_TOOL_PERMISSIONS.filter((p) => p.tool === t.slug),
]);

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number]["key"];
export type Permission = AdminPermission | ToolPermission;

export const ALL_PERMISSIONS: Permission[] = [
  ...ADMIN_PERMISSIONS.map((p) => p.key),
  ...TOOL_PERMISSIONS.map((p) => p.key),
];

export function isPermission(value: string): value is Permission {
  return (ALL_PERMISSIONS as string[]).includes(value);
}
