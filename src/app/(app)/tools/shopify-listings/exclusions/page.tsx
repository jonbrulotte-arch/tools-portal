import type { Metadata } from "next";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { LISTINGS_EXCLUSIONS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { ExclusionsClient } from "./exclusions-client";

export const metadata: Metadata = { title: "Shopify Listing Manager exclusions" };
export const dynamic = "force-dynamic";

export default async function ShopifyListingsExclusionsPage() {
  const user = await requireTool(LISTINGS_TOOL);
  const rows = await prisma.listingExclusion.findMany({ orderBy: { sku: "asc" } });
  return <ExclusionsClient rows={rows.map((r) => ({ id: r.id, sku: r.sku, note: r.note, addedBy: r.addedBy, createdAt: r.createdAt.toISOString() }))} canEdit={user.can(LISTINGS_EXCLUSIONS_PERMISSION)} />;
}
