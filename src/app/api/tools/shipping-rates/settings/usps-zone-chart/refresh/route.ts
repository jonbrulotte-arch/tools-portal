import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { refreshZoneChartFromUsps } from "@/lib/shipping/usps-zones";
import { SHIPPING_SETTINGS_PERMISSION, SHIPPING_TOOL } from "@/lib/shipping/access";

// Fetches each warehouse's current zone chart from USPS's online Domestic Zone Chart and saves it (audit-logged).
export async function POST() {
  const actor = await guard({ tool: SHIPPING_TOOL, permission: SHIPPING_SETTINGS_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  try {
    const result = await refreshZoneChartFromUsps({ id: actor.id, email: actor.email });
    if (result.warehouses.length && result.warehouses.every((w) => w.error)) return jsonError(result.warehouses.map((w) => `${w.name}: ${w.error}`).join(" "), 502);
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(errorMessage(err), 502);
  }
}
