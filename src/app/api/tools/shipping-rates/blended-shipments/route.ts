import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { jsonError } from "@/lib/api";
import { SHIPPING_TOOL } from "@/lib/shipping/access";
import { blendShipmentsQuery, loadBlendShipments } from "@/lib/shipping/blended-shipments";

// The shipments behind one product's blended cost (the detail dialog's drill-down).
export async function GET(req: Request) {
  const user = await guard({ tool: SHIPPING_TOOL });
  if (user instanceof NextResponse) return user;
  const q = blendShipmentsQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return jsonError("Give a part number, its billable weights and warehouses.");
  return NextResponse.json(await loadBlendShipments(q.data));
}
