import { toolSettingsPermission, type ToolPermission } from "@/lib/permissions";

export const LISTINGS_TOOL = "shopify-listings";
export const LISTINGS_SETTINGS_PERMISSION = toolSettingsPermission(LISTINGS_TOOL);
/** Start a run now, and delete products a run held back (the deletion cap). */
export const LISTINGS_RUN_PERMISSION: ToolPermission = "tool.shopify-listings.run";
/** Add, import and remove SKUs on the exclusion list. */
export const LISTINGS_EXCLUSIONS_PERMISSION: ToolPermission = "tool.shopify-listings.exclusions";
