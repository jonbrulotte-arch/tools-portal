import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";
import { logAudit } from "@/lib/audit";
import { isEmailConfigured } from "@/lib/graph-mail";
import { DEFAULT_API_VERSION } from "@/lib/shopify/client";
import { LISTINGS_SETTINGS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { publicListingStore } from "@/lib/shopify-listings/stores";
import { SettingsClient } from "./settings-client";

export const metadata: Metadata = { title: "Shopify Listing Manager settings" };
export const dynamic = "force-dynamic";

export default async function ShopifyListingsSettingsPage() {
  const user = await requireTool(LISTINGS_TOOL);
  if (!user.can(LISTINGS_SETTINGS_PERMISSION)) {
    await logAudit({ action: "access.denied", category: "AUTH", actorId: user.id, actorEmail: user.email, success: false, metadata: { page: "shopify-listings/settings", permission: LISTINGS_SETTINGS_PERMISSION } });
    redirect("/tools/shopify-listings");
  }
  const [s, stores, keyUsers, emailConfigured] = await Promise.all([
    getSetting("shopifyListings"),
    prisma.listingStore.findMany({ orderBy: { name: "asc" } }),
    prisma.userCredential.findMany({ where: { provider: "salsify", user: { status: "ACTIVE" } }, select: { user: { select: { id: true, name: true, email: true } } } }),
    isEmailConfigured(),
  ]);
  return <SettingsClient initial={s} stores={stores.map(publicListingStore)} keyUsers={keyUsers.map((k) => k.user)} defaultApiVersion={DEFAULT_API_VERSION} emailConfigured={emailConfigured} />;
}
