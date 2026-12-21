import { describe, expect, it } from "vitest";
import { activeRows, isDiscontinued, overLimit, overLimitMessage } from "@/lib/walmart-comms/sku-cleanup/plan";

const row = (sku: string, lifecycle: string, publish = "PUBLISHED") => ({ sku, itemId: "1", itemName: "N", lifecycle, publish, category: "" });

describe("SKU Clean Up", () => {
  it("matches the Discontinued value ignoring case and spaces, in any of several values", () => {
    expect(isDiscontinued(["Discontinued"], "Discontinued")).toBe(true);
    expect(isDiscontinued([" discontinued "], "Discontinued")).toBe(true);
    expect(isDiscontinued(["Active", "DISCONTINUED"], "Discontinued")).toBe(true);
    expect(isDiscontinued(["Discontinued soon"], "Discontinued")).toBe(false);
    expect(isDiscontinued([], "Discontinued")).toBe(false);
    expect(isDiscontinued(null, "Discontinued")).toBe(false);
    expect(isDiscontinued(["x"], " ")).toBe(false);
  });

  it("keeps listings still in the assortment, published or not", () => {
    const rows = [row("A", "ACTIVE"), row("B", "ACTIVE", "UNPUBLISHED"), row("C", "ARCHIVED"), row("D", "RETIRED"), row("E", "active")];
    expect(activeRows(rows).map((r) => r.sku)).toEqual(["A", "B", "E"]);
  });

  it("applies the Live limit", () => {
    expect(overLimit(50, 50)).toBe(false);
    expect(overLimit(51, 50)).toBe(true);
    expect(overLimitMessage(312, 50)).toMatch(/Found 312 discontinued SKUs, more than the Live limit of 50, so none were retired/);
  });
});
