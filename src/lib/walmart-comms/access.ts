import { toolSettingsPermission } from "@/lib/permissions";

export const WALMART_COMMS_TOOL = "walmart-comms";
/** Manage the tool's settings: Walmart API keys, email sender, notification types and recipients, schedule. */
export const WALMART_COMMS_SETTINGS = toolSettingsPermission(WALMART_COMMS_TOOL);
/** Run a check now and resend events. */
export const WALMART_COMMS_RUN = "tool.walmart-comms.run" as const;
