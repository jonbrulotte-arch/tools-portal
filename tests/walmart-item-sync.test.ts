import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { diffValues, parseCsv, readItemReport, reportText, statusValue, targetValues, valuesHash } from "@/lib/walmart-comms/item-sync/plan";

const HEADER = "SKU,Item ID,Product Name,Lifecycle Status,Publish Status,Shipping Weight Unit,Primary Category Path,Lagtime Category";
const CSV = [
  `﻿${HEADER}`,
  `A100,111,"Wrench, 10 mm",ACTIVE,PUBLISHED,"""LB""","[""Home Page"",""Tools""]",Tools`,
  `B200,222,"Socket ""deep""\nset",ARCHIVED,UNPUBLISHED,"","",`,
  `,333,No SKU,ACTIVE,PUBLISHED,,,Tools`,
  `A100,444,Duplicate,ACTIVE,PUBLISHED,,,Tools`,
  "",
].join("\r\n");

describe("Item ID Sync: reading the Item report", () => {
  it("parses quoted fields, doubled quotes, commas and line breaks inside quotes, and a BOM", () => {
    const rows = parseCsv(CSV);
    expect(rows[0][0]).toBe("SKU");
    expect(rows[1]).toEqual(["A100", "111", "Wrench, 10 mm", "ACTIVE", "PUBLISHED", '"LB"', '["Home Page","Tools"]', "Tools"]);
    expect(rows[2][2]).toBe('Socket "deep"\nset');
    expect(rows).toHaveLength(5);
  });

  it("finds the columns by name, skips rows without a SKU and repeated SKUs", () => {
    const { rows, skipped } = readItemReport(CSV);
    expect(skipped).toBe(2);
    expect(rows).toEqual([
      { sku: "A100", itemId: "111", itemName: "Wrench, 10 mm", lifecycle: "ACTIVE", publish: "PUBLISHED", category: "Tools" },
      { sku: "B200", itemId: "222", itemName: 'Socket "deep"\nset', lifecycle: "ARCHIVED", publish: "UNPUBLISHED", category: "" },
    ]);
  });

  it("accepts headers written differently", () => {
    const { rows } = readItemReport("sku,ITEM ID,product name,Life Cycle Status,Publish_Status,Lagtime category\nX,1,Name,ACTIVE,PUBLISHED,Tools\n");
    expect(rows[0]).toMatchObject({ sku: "X", lifecycle: "ACTIVE", category: "Tools" });
  });

  it("names the missing columns", () => {
    expect(() => readItemReport("SKU,Item ID,Product Name\nX,1,Y\n")).toThrow(/"Lifecycle Status", "Publish Status", "Lagtime Category"/);
    expect(() => readItemReport("")).toThrow(/empty/);
  });

  it("reads a zip holding the CSV", async () => {
    const zip = new JSZip();
    zip.file("readme.txt", "x");
    zip.file("ItemReport.csv", CSV);
    const bytes = await zip.generateAsync({ type: "uint8array" });
    expect(readItemReport(await reportText(bytes)).rows).toHaveLength(2);
    expect(await reportText(new TextEncoder().encode("a,b"))).toBe("a,b");
  });
});

describe("Item ID Sync: values", () => {
  it("joins the statuses, leaving the status alone when one part is missing", () => {
    expect(statusValue("ACTIVE", "PUBLISHED")).toBe("ACTIVE - PUBLISHED");
    expect(statusValue("ACTIVE", "")).toBe("");
  });

  it("writes only given values that differ from Salsify's", () => {
    const t = targetValues({ sku: "A", itemId: "1", itemName: "N", lifecycle: "ACTIVE", publish: "PUBLISHED", category: "" });
    expect(t).toEqual({ itemId: "1", itemName: "N", status: "ACTIVE - PUBLISHED", category: "" });
    expect(diffValues({ itemId: "1", itemName: "Old", status: "", category: "Tools" }, t)).toEqual({ itemName: "N", status: "ACTIVE - PUBLISHED" });
    expect(valuesHash(t)).toBe(valuesHash({ ...t }));
    expect(valuesHash(t)).not.toBe(valuesHash({ ...t, category: "Tools" }));
  });
});
