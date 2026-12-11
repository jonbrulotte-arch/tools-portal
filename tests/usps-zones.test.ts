import { describe, expect, it } from "vitest";
import { deflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import * as lookup from "@/lib/shipping/usps-zones";
import { parseZoneChart, prefixesByZone, readZip, uspsZone, usZip3, zip3, type ZoneChart } from "@/lib/shipping/usps-zones";
import { parseReport } from "@/lib/shipping/report";
import { uspsZoneZips, buildQuoteGrid } from "@/lib/shipping/runner";
import { priceChoices, type ChoicePackage } from "@/lib/shipping/carrier-choice";
import { SETTING_DEFAULTS } from "@/lib/settings";

// A synthetic Format2.txt: every destination is zone 5 from each origin, except the ones given.
function format2(rows: Record<string, Record<string, string>>, date = "04012024") {
  const lines = [date.padEnd(2002, " ")];
  for (const [origin, zones] of Object.entries(rows)) {
    let line = origin;
    for (let d = 1; d <= 999; d++) line += (zones[String(d).padStart(3, "0")] ?? "5") + " ";
    lines.push(line.slice(0, 2001));
  }
  return lines.join("\r\n");
}
const ZONES = { "282": "8", "850": "3", "900": "3", "001": "0", "967": "A", "890": "1" };
const TEXT = format2({ "891": ZONES, "431": { "100": "4" } });

/** A minimal zip archive (deflated entries), like the one USPS publishes. */
function zip(files: Record<string, string>) {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(content, "latin1"));
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

// 100+ origin rows are needed for the file to be accepted
const big = (date?: string) => format2(Object.fromEntries([["891", ZONES], ["431", { "100": "4" }], ...Array.from({ length: 120 }, (_, i) => [String(500 + i), {}])]), date);

describe("USPS zone chart", () => {
  it("reads Format2.txt, alone or in USPS's zip", () => {
    const plain = parseZoneChart(Buffer.from(big()));
    expect(plain.effectiveDate).toBe("2024-04-01");
    expect(Object.keys(plain.origins)).toHaveLength(122);
    const zipped = parseZoneChart(zip({ "readme.txt": "hello", "Format2.txt": big("12312026") }));
    expect(zipped.effectiveDate).toBe("2026-12-31");
    expect(zipped.origins["891"]).toBe(plain.origins["891"]);
    expect(readZip(zip({ "a.txt": "abc" })).get("a.txt")?.toString()).toBe("abc");
  });

  it("refuses files that aren't the zone chart", () => {
    expect(() => parseZoneChart(Buffer.from(TEXT))).toThrow("930 origin");
    expect(() => parseZoneChart(zip({ "readme.txt": "x" }))).toThrow("no Format2.txt");
    expect(() => parseZoneChart(Buffer.from("not a chart"))).toThrow();
    const bad = big().replace(/\n891(.)/, "\n891X");
    expect(() => parseZoneChart(Buffer.from(bad))).toThrow("891");
  });

  it("looks a zone up by 3-digit prefixes", () => {
    const chart = parseZoneChart(Buffer.from(big()));
    expect(uspsZone(chart, "89113", "28202")).toBe(8);
    expect(uspsZone(chart, "89113", "900")).toBe(3);
    expect(uspsZone(chart, "89113", "89001")).toBe(2); // zone 1 counts as 2
    expect(uspsZone(chart, "89113", "96701")).toBeNull(); // offshore
    expect(uspsZone(chart, "89113", "00101")).toBeNull(); // unused prefix
    expect(uspsZone(chart, "43125", "10001")).toBe(4);
    expect(uspsZone(chart, "99999", "10001")).toBeNull(); // origin not in the chart
    expect(uspsZone(null, "89113", "28202")).toBeNull();
    expect(zip3(" 28202-1234")).toBe("282");
    expect(zip3("")).toBeNull();
    expect(prefixesByZone(chart, "89113")[8]).toEqual(["282"]);
  });
});

describe("US destination ZIP prefixes", () => {
  it("keeps 3 digits of US ZIPs and rejects foreign postal codes", () => {
    expect(usZip3("460521374")).toBe("460");
    expect(usZip3("02134")).toBe("021");
    expect(usZip3("2134")).toBe("021");
    expect(usZip3("21341234")).toBe("021");
    expect(usZip3("28202-1234", "US")).toBe("282");
    expect(usZip3("85004", "UNITED STATES")).toBe("850");
    expect(usZip3("85004", "usa")).toBe("850");
    expect(usZip3("V9N0A9", "CA")).toBeNull();
    expect(usZip3("264400", "CN")).toBeNull();
    expect(usZip3("264400")).toBeNull();
    expect(usZip3("2676BH", "NL")).toBeNull();
    expect(usZip3("1300", "BE")).toBeNull();
    expect(usZip3("85004", "MX")).toBeNull();
    expect(usZip3("")).toBeNull();
    expect(usZip3(null)).toBeNull();
    expect(usZip3("00012")).toBeNull();
  });
});

describe("cost report with destination ZIPs", () => {
  const chart: ZoneChart = parseZoneChart(Buffer.from(big()));
  async function workbook(rows: Record<string, string | number>[]) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("UPS and USPS");
    const cols = ["shipsource", "transactiondate", "trackingnumber", "weight", "billedweight", "zone", "transactionamount", "originzip", "destinationcity", "destinationstate", "destinationzip", "destinationcountry", "ups_chargeclasscode", "ups_chargedescription"];
    ws.addRow(cols);
    for (const r of rows) ws.addRow(cols.map((c) => r[c] ?? null));
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
  const rows: Record<string, string | number>[] = [
    // UPS from LV to 850xx (Phoenix area) is UPS zone 4: USPS labels to the same prefix go in UPS zone 4
    { shipsource: "UPS", transactiondate: "2026-08-01", trackingnumber: "1Z7963050000000001", billedweight: "2", zone: "004", transactionamount: 9.35, ups_chargeclasscode: "FRT", ups_chargedescription: "Ground Residential", destinationcity: "TEMPE", destinationstate: "AZ", destinationzip: "85281-1234" },
    { shipsource: "USPS", transactiondate: "2026-08-02", trackingnumber: "9400000000000001", weight: "0.4", transactionamount: 6.1, originzip: "89113", destinationcity: "PHOENIX", destinationstate: "AZ", destinationzip: "85004" },
    // no UPS shipments to 282 or Charlotte: UPS zone by distance, USPS zone from the chart
    { shipsource: "USPS", transactiondate: "2026-08-02", trackingnumber: "9400000000000002", weight: "1.5", transactionamount: 8.2, originzip: "89113", destinationcity: "CHARLOTTE", destinationstate: "NC", destinationzip: "28202" },
    // a city that can't be found: placed by its USPS zone rather than the state's middle
    { shipsource: "USPS", transactiondate: "2026-08-02", trackingnumber: "9400000000000003", weight: "1.5", transactionamount: 8.2, originzip: "89113", destinationcity: "NOWHERESVILLE", destinationstate: "NC", destinationzip: "28299" },
    // no ZIP on the label
    { shipsource: "USPS", transactiondate: "2026-08-02", trackingnumber: "9400000000000004", weight: "1.5", transactionamount: 8.2, originzip: "89113", destinationcity: "PHOENIX", destinationstate: "AZ" },
  ];

  it("gives USPS labels their USPS zone, places them in UPS zones by prefix, and keeps only 3 digits", async () => {
    const { packages, aggregates, summary } = await parseReport(await workbook(rows), SETTING_DEFAULTS.shippingRates, undefined, chart);
    const by = (t: string) => packages.find((p) => p.tracking === t)!;
    expect(by("1Z7963050000000001")).toMatchObject({ zone: 4, destZip3: "852", uspsZone: 5 });
    expect(by("9400000000000001")).toMatchObject({ zone: 3, destZip3: "850", uspsZone: 3 }); // Phoenix: city by distance, no UPS to 850
    expect(by("9400000000000002")).toMatchObject({ destZip3: "282", uspsZone: 8 });
    expect(by("9400000000000003")).toMatchObject({ zone: 8, uspsZone: 8 });
    expect(by("9400000000000004")).toMatchObject({ destZip3: null, uspsZone: null });
    expect(aggregates.find((a) => a.carrier === "USPS" && a.zoneSource === "usps-chart")).toBeTruthy();
    expect(summary.uspsZones).toEqual({ zoned: 3, noZip: 1, chart: "2024-04-01", hasZipColumn: true });
    expect(summary.uspsZonePrefixes?.LV).toEqual({ 3: "850", 8: "282" });
    expect(JSON.stringify(packages)).not.toMatch(/85281|85004|28202/);
  });

  it("uses the UPS zone of the same prefix for USPS labels", async () => {
    const file = await workbook([rows[0], { ...rows[1], destinationcity: "GLENDALE", destinationzip: "85201" }]);
    const { packages, aggregates } = await parseReport(file, SETTING_DEFAULTS.shippingRates, undefined, chart);
    expect(packages.find((p) => p.carrier === "USPS")).toMatchObject({ zone: 4, uspsZone: 5 });
    expect(aggregates.find((a) => a.carrier === "USPS")).toMatchObject({ zoneSource: "ups-zip3" });
  });

  it("ignores foreign postal codes and restores dropped leading zeros", async () => {
    const ups = rows[0];
    const file = await workbook([
      ups,
      { ...ups, trackingnumber: "1Z7963050000000002", destinationcity: "WAVRE", destinationstate: "", destinationzip: "1300", destinationcountry: "BE" },
      { ...ups, trackingnumber: "1Z7963050000000003", destinationcity: "WEIFANG", destinationstate: "", destinationzip: "264400", destinationcountry: "CN" },
      { ...ups, trackingnumber: "1Z7963050000000004", destinationcity: "KATWIJK", destinationstate: "", destinationzip: "2676BH", destinationcountry: "NL" },
      { ...rows[1], trackingnumber: "9400000000000005", destinationcity: "BOSTON", destinationstate: "MA", destinationzip: "2134", destinationcountry: "UNITED STATES" },
    ]);
    const { packages } = await parseReport(file, SETTING_DEFAULTS.shippingRates, undefined, chart);
    const by = (t: string) => packages.find((p) => p.tracking === t);
    expect(by("1Z7963050000000001")).toMatchObject({ destZip3: "852" });
    for (const t of ["1Z7963050000000002", "1Z7963050000000003", "1Z7963050000000004"]) {
      const p = by(t);
      if (p) expect(p).toMatchObject({ destZip3: null, uspsZone: null });
    }
    expect(by("9400000000000005")).toMatchObject({ destZip3: "021" });
    expect(packages.every((p) => p.destZip3 === null || /^\d{3}$/.test(p.destZip3))).toBe(true);
    expect(JSON.stringify(packages)).not.toMatch(/264400|2676BH|85281|02134/);
  });

  it("works as before without a chart or a ZIP column", async () => {
    const { packages, summary } = await parseReport(await workbook(rows), SETTING_DEFAULTS.shippingRates);
    expect(packages.every((p) => p.uspsZone === null)).toBe(true);
    expect(summary.uspsZones?.chart).toBeNull();
  });
});

describe("USPS-zone quotes", () => {
  const chart = parseZoneChart(Buffer.from(big()));
  it("quotes USPS at each USPS zone, preferring the prefix we ship to most", () => {
    const zips = uspsZoneZips(SETTING_DEFAULTS.shippingRates.origins, chart, { LV: { 3: "900" } });
    expect(zips.LV[3]?.slice(0, 3)).toBe("900");
    expect(zips.LV[8]?.slice(0, 3)).toBe("282");
    expect(zips.GV[4]?.slice(0, 3)).toBe("100");
    expect(uspsZoneZips(SETTING_DEFAULTS.shippingRates.origins, null)).toEqual({});
    const s = SETTING_DEFAULTS.shippingRates;
    const grid = buildQuoteGrid(s, { fromReport: {}, bands: {}, uspsZoneZips: zips });
    const uz = grid.filter((q) => q.service === "GROUND_ADVANTAGE_UZ");
    expect(uz.length).toBeGreaterThan(0);
    expect(uz.every((q) => q.carrier === "USPS" && zips[q.origin][q.zone] === q.destZip)).toBe(true);
    expect(buildQuoteGrid(s, { fromReport: {}, bands: {} }).some((q) => q.service === "GROUND_ADVANTAGE_UZ")).toBe(false);
  });

  it("prices a USPS label at its USPS zone in the Carrier choice report", () => {
    const pkg: ChoicePackage = { tracking: "1", carrier: "USPS", service: "GROUND_ADVANTAGE", origin: "LV", zone: 4, actualWeight: 2, billedWeight: 2, cost: 9, shippedAt: null, po: null, so: null, marketplace: null, channel: null, reference: null, shipRef: null, destCompany: null, destState: null, uspsZone: 3 };
    const chartCells = [
      { service: "GROUND_ADVANTAGE", origin: "LV", zone: 4, weight: 2, amount: 10 },
      { service: "GROUND_ADVANTAGE_UZ", origin: "LV", zone: 3, weight: 2, amount: 8 },
    ];
    const mix = { resShare: {}, upsUplift: {}, upsUpliftByBand: {} };
    expect(priceChoices([pkg], chartCells, mix)[0].uspsQuote).toBe(8);
    expect(priceChoices([{ ...pkg, uspsZone: null }], chartCells, mix)[0].uspsQuote).toBe(10);
    expect(priceChoices([{ ...pkg, uspsZone: 7 }], chartCells, mix)[0].uspsQuote).toBe(10); // no USPS-zone quote there
  });
});

describe("USPS's online zone chart", () => {
  const { parseLookupChart, changedPrefixes } = lookup;
  const response = {
    ZIPCodeError: "",
    ShippingDateError: "",
    PageError: "",
    EffectiveDate: "December 1, 2026",
    Column0: [{ ZipCodes: "005---089", Zone: "8" }, { ZipCodes: "090---099", Zone: "8+" }, { ZipCodes: "100---288", Zone: "8" }, { ZipCodes: "289", Zone: "7*" }],
    Column1: [{ ZipCodes: "290---899", Zone: "5" }],
    Column2: [{ ZipCodes: "900---966", Zone: "3" }, { ZipCodes: "96700", Zone: "8" }, { ZipCodes: "967---994", Zone: "4" }],
    Column3: [{ ZipCodes: "995---998", Zone: "8" }, { ZipCodes: "999", Zone: "7" }],
  };

  it("turns the lookup into a zone row", () => {
    const r = parseLookupChart(response);
    expect(r.effectiveDate).toBe("2026-12-01");
    expect(r.row).toHaveLength(999);
    const at = (p: string) => r.row[Number(p) - 1];
    expect([at("005"), at("095"), at("289"), at("500"), at("900"), at("980")]).toEqual(["8", "8", "7", "5", "3", "4"]);
    // offshore prefixes stay out of zones 2–8, as in the matrix file
    expect([at("006"), at("968"), at("999")]).toEqual(["A", "A", "A"]);
    expect(at("001")).toBe("0"); // not listed
  });

  it("refuses errors and short answers", () => {
    expect(() => parseLookupChart({ ...response, ZIPCodeError: "Invalid ZIP Code" })).toThrow("Invalid ZIP Code");
    expect(() => parseLookupChart({ ...response, Column1: [] })).toThrow("only");
  });

  it("counts destination prefixes that changed zone", () => {
    const before = "5".repeat(999);
    const after = "6" + "5".repeat(997) + "A";
    expect(changedPrefixes(before, after)).toBe(2);
    expect(changedPrefixes(before, before)).toBe(0);
    expect(changedPrefixes(undefined, after)).toBe(0);
  });
});
