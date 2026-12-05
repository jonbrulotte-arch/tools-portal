import type { Metadata } from "next";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { LogClient } from "./log-client";

export const metadata: Metadata = { title: "Shopify Listing Manager log" };

export default async function ShopifyListingsLogPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireTool(LISTINGS_TOOL);
  const sp = await searchParams;
  const stores = await prisma.listingStore.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } });
  const initial = { store: sp.store ?? "", run: sp.run ?? "", action: sp.action ?? "", status: sp.status ?? "", from: sp.from ?? "", to: sp.to ?? "", q: sp.q ?? "" };
  return <LogClient stores={stores} initial={initial} />;
}
