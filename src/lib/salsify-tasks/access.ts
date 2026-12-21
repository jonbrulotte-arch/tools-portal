import { toolSettingsPermission, type ToolPermission } from "@/lib/permissions";

export const SALSIFY_TASKS_TOOL = "salsify-tasks";
export const SALSIFY_TASKS_SETTINGS_PERMISSION = toolSettingsPermission(SALSIFY_TASKS_TOOL);
/** Start and stop a run (which writes to Salsify). */
export const SALSIFY_TASKS_RUN_PERMISSION: ToolPermission = "tool.salsify-tasks.run";
