// Plain-language explanations behind the ⓘ icons on Product quote and the Products tab's product dialog. Client-safe
// (no server imports), so the thresholds are literals; tests/help-text.test.ts checks they match blended-cost.ts.

export const HELP_THRESHOLDS = { ownShipments: 5, bandShipments: 20, resShareShipments: 50, maxUpsUplift: 0.6, noSurchargeFromLb: 50 };
const T = HELP_THRESHOLDS;

export const FORM_HELP = {
  part: "The part to quote. Look it up in Salsify to fill in its shipping weight and box size, or leave it and type them by hand.",
  lookup: "Reads the part's shipping weight and box size from Salsify with your own API key. If the shipping fields are empty, the UPC (retail package) fields are used and marked.",
  upcFallback: "Salsify has no complete shipping weight and size for this part, so the UPC (retail package) values are used. They describe the retail package, not the shipping box: check them before relying on the quote.",
  upcMixed: "Some shipping fields are empty in Salsify, so those values came from the UPC (retail package) fields. Check them before relying on the quote.",
  weight: "The packed shipping weight in pounds. Carriers charge by this or the box's size weight, whichever is bigger.",
  length: "The shipping box's longest side, in inches. Used for dimensional (size) weight and the USPS nonstandard fee (over 22\" or 30\").",
  width: "The box's width in inches, for dimensional weight and the USPS volume fee (over 2 cubic feet).",
  height: "The box's height in inches, for dimensional weight and the USPS volume fee (over 2 cubic feet).",
  billable:
    "The weight each carrier charges. UPS: each side rounded to the nearest inch, multiplied, ÷ 139, rounded up, compared with the real weight rounded up to a pound; the bigger wins. USPS: dimensional weight (÷ 166) only for boxes over 1 cubic foot; otherwise the real weight, in ounce steps under 1 lb.",
  warehouses: "Which warehouses to quote from. Quote all of them for a complete blended cost.",
  rateChart: "The quote run (rate chart) whose prices appear next to each live quote. Its destination ZIPs are used for the live quotes too, so both prices are for the same trip.",
};

export const BLEND_HELP = {
  card: "One expected shipping cost per unit for ROIs, combining warehouses, zones, home/business addresses and carriers the way this part's orders really go. The SKU walk-through tab explains every step.",
  cost: "The expected cost of shipping one order of this part: each warehouse/zone cost, weighted by where its orders go, less what customers paid to expedite.",
  netOfExpedited: "Some customers pay to expedite. With the default setting (net of customer payment) that money offsets our cost, so it's taken off the carrier cost.",
  range: "The cheapest and most expensive single warehouse/zone cost: what one order could cost to the nearest and the furthest zone.",
  split: "The share of this part's orders each warehouse ships. It decides how much each warehouse's prices count.",
  basis: `How the warehouse split was decided, trying in order: the part's own shipments we paid for (at least ${T.ownShipments}); stocked in one warehouse only; stocked in both (the one with most stock); its few shipments; else the company-wide split.`,
  carrier: `How much of each order is priced at USPS vs UPS. With the actual carrier mix (default): the part's own shipments (at least ${T.ownShipments}), else how the warehouse ships packages of this weight (at least ${T.bandShipments}), else every warehouse's, else the cheaper carrier. With "cheapest carrier", every order takes the cheaper one.`,
  surcharges: `UPS invoices add charges a quote can't see (delivery area, address corrections, size handling). Each warehouse's UPS prices are raised by what it really paid on top, as a ratio of what quotes cover (capped at ${Math.round(T.maxUpsUplift * 100)}%; none from ${T.noSurchargeFromLb} lb).`,
  uspsFee: "USPS charges extra for long or large boxes. Live Endicia quotes already include it; it's added only to USPS prices that had to come from the rate chart, so it's counted once.",
  stock: "Units on hand at this warehouse, from Mango (allocated = already promised to orders).",
  shipments: "This part's shipments from the warehouse in the period shown, all carriers and payers. Collect/third-party ones are left out of the split.",
  footnote: "Where the data comes from and what's left out: collect/third-party UPS shipments (the customer paid), expedited orders, the channel filter, and UPS shipments not invoiced yet.",
  zoneTable: "The expected cost of one order from each warehouse to each zone, and the share of this part's orders that cell represents (warehouse share × zone share).",
  zone: "Zones are UPS zones, 2 (close) to 8 (far). Each cell combines USPS and UPS prices for that zone's quote ZIP.",
  ofOrders: "How much this cell counts in the blended cost: the warehouse's share × that zone's share of its packages.",
};

export const RATES_HELP = {
  zone: "The UPS zone, 2 (close) to 8 (far), and the destination ZIP every quote for that zone was sent to.",
  usps: "USPS Ground Advantage from Endicia. Same price to homes and businesses. Includes any USPS nonstandard fee for this box.",
  com: "UPS Ground to a business address, at our negotiated rates.",
  res: "UPS Ground to a home address. Includes UPS's home-delivery charge.",
  quote: "The live price today for this exact weight and box.",
  chart: "The rate chart's price (the quote run) at the billable weight. Priced by weight only, so it never includes the USPS nonstandard fee.",
  diff: "How far the live quote is from the chart, in %. For USPS it compares with chart + the nonstandard fee, since the live quote includes the fee. A big difference means rates changed since the chart was built.",
  cheapest: "The cheaper carrier for a business address (USPS vs UPS commercial) and a home address (USPS vs UPS residential), on the live quotes.",
  feeNote: "Endicia prices the real box, so its USPS quote includes the nonstandard fee; the rate chart is priced by weight only. That's why live USPS quotes sit above the chart by the fee.",
  card: "Every live quote next to the rate chart's price at the billable weight, per warehouse and zone.",
  avgDiff: "The average size of the difference between live quotes and the chart, across every price that has both.",
};

export const DRILL_HELP = {
  toggle: "Lists the actual shipments behind this cost: this part's own shipments (from Mango and the cost report) and how its warehouses ship packages of this weight.",
  shipped: "The date the shipment went out.",
  channel: "The sales channel: UPS reference 5, else Customer_Number, from the cost report (for a shipment not in it yet, the channel the report pairs with its marketplace).",
  po: "The customer's purchase order number.",
  so: "Our sales order number in Mango.",
  tracking: "The carrier tracking number.",
  warehouse: "The warehouse that shipped it.",
  carrier: "The carrier and who paid: UPS prepaid, UPS collect/third party, UPS not invoiced yet, or USPS.",
  counted: "Whether it counts in the warehouse and carrier split: collect/third-party (the customer paid) and, with that setting, expedited shipments don't.",
  source: "Where the shipment record came from: the cost report (with what we paid) or Mango's inventory page (not in a cost report yet).",
  units: "Units of this product in the order.",
  zone: "The UPS zone of the shipment (USPS labels: the UPS zone they were placed in).",
  billed: "The weight the carrier billed.",
  paid: "What we paid for the shipment (from the cost report). USPS costs include the nonstandard fee for one-product orders, since Mango's cost doesn't have it yet.",
  other: "Other products in the same order. With several products the box isn't this part's alone, so no nonstandard fee is added.",
  chUsps: "USPS packages from this channel or marketplace at this weight.",
  chUps: "UPS packages from this channel or marketplace at this weight.",
  chShare: "Share of the channel's packages that went USPS.",
  chAvgUsps: "Average we paid per USPS package for this channel.",
  chAvgUps: "Average we paid per UPS package for this channel.",
  chExpedite: "What its customers paid to expedite, per package at this weight.",
  actualBilled: "Actual weight / the weight the carrier billed.",
};
