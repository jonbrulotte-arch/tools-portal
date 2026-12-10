import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { clearZoneChartCache, parseZoneChart } from "@/lib/shipping/usps-zones";
import { SHIPPING_SETTINGS_PERMISSION, SHIPPING_TOOL } from "@/lib/shipping/access";

const MAX_BYTES = 20 * 1024 * 1024;

// Upload USPS's National Zone Charts Matrix (the zip from PostalPro, or its Format2.txt). It replaces the previous one.
export async function POST(req: Request) {
  const actor = await guard({ tool: SHIPPING_TOOL, permission: SHIPPING_SETTINGS_PERMISSION });
  if (actor instanceof NextResponse) return actor;
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return jsonError("Choose the USPS zone chart file (.zip or Format2.txt).");
  if (!/\.(zip|txt)$/i.test(file.name)) return jsonError("Upload the .zip from USPS, or the Format2.txt inside it.");
  if (file.size > MAX_BYTES) return jsonError("The file is larger than 20 MB.");
  try {
    const chart = parseZoneChart(Buffer.from(await file.arrayBuffer()));
    const saved = await prisma.$transaction(async (tx) => {
      await tx.uspsZoneChart.deleteMany({});
      return tx.uspsZoneChart.create({
        data: { fileName: file.name.slice(0, 200), effectiveDate: chart.effectiveDate ? new Date(`${chart.effectiveDate}T00:00:00Z`) : null, origins: chart.origins as Prisma.InputJsonValue, uploadedById: actor.id, uploadedBy: actor.email },
      });
    });
    clearZoneChartCache();
    const origins = Object.keys(chart.origins).length;
    await logAudit({ action: "shipping.usps_zone_chart_uploaded", category: "TOOL", actorId: actor.id, actorEmail: actor.email, targetType: "UspsZoneChart", targetId: saved.id, metadata: { fileName: file.name, effectiveDate: chart.effectiveDate, origins } });
    return NextResponse.json({ ok: true, effectiveDate: chart.effectiveDate, origins, uploadedAt: saved.createdAt.toISOString(), fileName: saved.fileName, uploadedBy: saved.uploadedBy });
  } catch (err) {
    await logAudit({ action: "shipping.usps_zone_chart_uploaded", category: "TOOL", actorId: actor.id, actorEmail: actor.email, success: false, metadata: { fileName: file.name, error: errorMessage(err) } });
    return jsonError(errorMessage(err));
  }
}
