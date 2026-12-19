import { NextResponse } from "next/server";
import { guard } from "@/lib/rbac";
import { errorMessage, jsonError, parseBody } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { PACKAGING_TOOL } from "@/lib/packaging/access";
import { optionRatesSchema } from "@/lib/packaging/schemas";
import { optionRates } from "@/lib/packaging/option-rates";

// Quotes one packaging option with the Shipping Rates Generator (every warehouse × zone) and blends it.
export async function POST(req: Request) {
  const user = await guard({ tool: PACKAGING_TOOL });
  if (user instanceof NextResponse) return user;
  const body = await parseBody(req, optionRatesSchema);
  if (body instanceof NextResponse) return body;
  const { packaging, ...pkg } = body;
  try {
    const r = await optionRates(pkg);
    await logAudit({
      action: "packaging.option_quoted",
      category: "TOOL",
      actorId: user.id,
      actorEmail: user.email,
      success: r.failed < r.quotes,
      metadata: { packaging, partNumber: pkg.partNumber, weight: pkg.weight, dims: { length: pkg.length, width: pkg.width, height: pkg.height }, mode: r.mode, quotes: r.quotes, failed: r.failed, blended: r.blended?.cost ?? null },
    });
    return NextResponse.json(r);
  } catch (err) {
    await logAudit({ action: "packaging.option_quoted", category: "TOOL", actorId: user.id, actorEmail: user.email, success: false, metadata: { packaging, error: errorMessage(err) } });
    return jsonError(errorMessage(err), 500);
  }
}
