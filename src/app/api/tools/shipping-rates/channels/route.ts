import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { SHIPPING_SETTINGS_PERMISSION, SHIPPING_TOOL } from "@/lib/shipping/access";
import { loadChannelList } from "@/lib/shipping/channel-list";

// The channels to choose from for the blended cost's channel filter (Settings).
export async function GET() {
  const user = await guard({ tool: SHIPPING_TOOL, permission: SHIPPING_SETTINGS_PERMISSION });
  if (user instanceof NextResponse) return user;
  return NextResponse.json(await loadChannelList());
}
