import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { SALSIFY_TASKS_SETTINGS_PERMISSION, SALSIFY_TASKS_TOOL } from "@/lib/salsify-tasks/access";
import { SettingsClient } from "./settings-client";

export const metadata: Metadata = { title: "Salsify Task Manager settings" };
export const dynamic = "force-dynamic";

export default async function SalsifyTasksSettingsPage() {
  const user = await requireTool(SALSIFY_TASKS_TOOL);
  if (!user.can(SALSIFY_TASKS_SETTINGS_PERMISSION)) {
    await logAudit({ action: "access.denied", category: "AUTH", actorId: user.id, actorEmail: user.email, success: false, metadata: { page: "salsify-tasks/settings", permission: SALSIFY_TASKS_SETTINGS_PERMISSION } });
    redirect("/tools/salsify-tasks");
  }
  const [s, keyUsers, listings] = await Promise.all([
    getSetting("salsifyTasks"),
    prisma.userCredential.findMany({ where: { provider: "salsify", user: { status: "ACTIVE" } }, select: { user: { select: { id: true, name: true, email: true } } } }),
    getSetting("shopifyListings"),
  ]);
  // until saved, suggest the organization the Listing Manager already uses
  const initial = s.salsify.orgId ? s : { ...s, salsify: { ...s.salsify, orgId: listings.salsify.orgId } };
  return <SettingsClient initial={initial} keyUsers={keyUsers.map((k) => k.user)} />;
}
