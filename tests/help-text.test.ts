import { describe, expect, it } from "vitest";
import { MAX_UPS_UPLIFT, MIN_BAND_SHIPMENTS, MIN_BAND_MIX_SHIPMENTS, MIN_ORIGIN_SHIPMENTS_FOR_RES_SHARE, MIN_OWN_SHIPMENTS, NO_UPS_SURCHARGE_FROM_LB, RELIABLE_PCT } from "@/lib/shipping/blended-cost";
import { ANALYSIS_HELP, API_HELP, BLEND_HELP, CHOICE_HELP, DRILL_HELP, FORM_HELP, HELP_THRESHOLDS, PRODUCTS_HELP, QUOTES_HELP, RATES_HELP, REPORTS_HELP, SETTINGS_HELP } from "@/components/shipping/help-text";

describe("ⓘ help text (every Shipping Rates tab)", () => {
  it("quotes the same thresholds the blended cost uses", () => {
    expect(HELP_THRESHOLDS).toEqual({
      ownShipments: MIN_OWN_SHIPMENTS,
      bandShipments: MIN_BAND_MIX_SHIPMENTS,
      resShareShipments: MIN_ORIGIN_SHIPMENTS_FOR_RES_SHARE,
      maxUpsUplift: MAX_UPS_UPLIFT,
      noSurchargeFromLb: NO_UPS_SURCHARGE_FROM_LB,
      realityBand: MIN_BAND_SHIPMENTS,
      reliablePct: RELIABLE_PCT,
    });
  });

  it("every explanation has text", () => {
    for (const group of [FORM_HELP, BLEND_HELP, RATES_HELP, DRILL_HELP, PRODUCTS_HELP, ANALYSIS_HELP, CHOICE_HELP, REPORTS_HELP, QUOTES_HELP, API_HELP, SETTINGS_HELP]) for (const [k, v] of Object.entries(group)) expect(v.trim().length, k).toBeGreaterThan(20);
  });
});
