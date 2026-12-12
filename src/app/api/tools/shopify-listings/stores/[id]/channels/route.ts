import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { LISTINGS_SETTINGS_PERMISSION, LISTINGS_TOOL } from "@/lib/shopify-listings/access";
import { connectionFor } from "@/lib/shopify-listings/stores";
import { defaultChannels, fetchChannels } from "@/lib/shopify-listings/shopify";

/** The store's sales channels, for choosing which ones Group 1 products are added to. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await guard({ tool: LISTINGS_TOOL, permission: LISTINGS_SETTINGS_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const store = await prisma.listingStore.findUnique({ where: { id } });
  if (!store) return jsonError("Store not found", 404);
  try {
    const channels = await fetchChannels(connectionFor(store));
    // keep the saved channels' display names current (older versions saved catalog titles)
    const names = store.channelIds.map((cid, i) => channels.find((c) => c.id === cid)?.name ?? store.channelNames[i] ?? cid);
    if (names.join("\n") !== store.channelNames.join("\n")) await prisma.listingStore.update({ where: { id }, data: { channelNames: names } });
    return NextResponse.json({ channels, defaults: defaultChannels(channels).map((c) => c.id) });
  } catch (err) {
    return jsonError(`Couldn't read the store's sales channels: ${errorMessage(err)}`, 502);
  }
}
