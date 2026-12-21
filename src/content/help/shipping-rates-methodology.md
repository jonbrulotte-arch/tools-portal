This page explains how the Shipping Rates Generator arrives at every number it shows: where the data comes from, each formula, and the assumptions and limits behind them. The day-to-day guide is *Shipping Rates Generator: guide*.

## 1. Data sources

| Source | What it provides | When it's refreshed |
| --- | --- | --- |
| **Cost reports**: Mango's Ship Cost History (UPS invoice lines and USPS labels) | What we actually paid per package; which warehouse shipped it; destination city and state; zone; billed weight; the Mango order it belongs to and the order's products (part numbers and quantities) | Weekly from Mango, the last 90 days (Settings → Mango cost import), or uploaded by hand |
| **Quote runs**: UPS Rating API and Endicia (USPS) | Current prices for every warehouse × zone × weight × service (the "rate chart") | Weekly (Settings → Scheduled quote run) |
| **Products runs**: Salsify list, then live quotes | Each product's shipping weight and box size, quoted from each warehouse to each zone | Weekly (Settings → Products (Salsify list)) |
| **Mango order search** | The products on cost report orders whose items the export didn't carry, by SO number | After each cost report import (Settings → Mango inventory) |
| **Mango inventory page** | Each product's stock per warehouse, and its orders last month with tracking numbers (used for shipments newer than the cost report, and collect ones) | Daily (Settings → Mango inventory) |
| **Settings** | Warehouses and their ZIPs, the UPS account → warehouse list, destination ZIPs per zone | When changed |

Simulated mode replaces carrier prices with placeholder formulas. Every number based on them is labelled **Simulated** and is never pushed to Salsify.

## 2. Weights and billable weight

**Weight tiers.** Prices and history are grouped into the same tiers so they line up exactly:
- **USPS Ground Advantage**: 4 oz, 8 oz, 12 oz, 15.99 oz, then whole pounds (rounded up), up to 20 lb by default (70 lb limit).
- **UPS Ground**: whole pounds, rounded up, at least 1 lb, up to 150 lb.

**Dimensional (billable) weight.** Carriers charge the greater of the actual weight and the dimensional weight:

| Carrier | Dimensional weight | Applies when |
| --- | --- | --- |
| UPS Ground | L × W × H ÷ 139, each side rounded to the nearest inch, then rounded up to the next pound | Always |
| USPS Ground Advantage | L × W × H ÷ 166, rounded up to the next pound | Only parcels over 1 cubic foot (1,728 in³) |

*Example:* a 6 lb box of 18 × 14 × 12 in is 3,024 in³:
- **UPS:** 3,024 ÷ 139 = 21.8, so it bills at **22 lb**.
- **USPS:** 3,024 ÷ 166 = 18.2, so it bills at **19 lb**.

The rate chart is read at these billable weights. For UPS, a product quote also returns the weight **UPS actually billed**, using its rules for our account, and that weight is used instead. Our contract can use a larger divisor than 139. For example, 41561 (24.65 lb, 18.2 × 18.1 × 26.1 in.) is 61 lb by the standard rule, but UPS bills it at 39 lb, in its quotes and on every box in the cost report.

## 3. What we paid (cost reports)

Each cost report is turned into one cost per package:
- **UPS:** every invoice line with the same tracking number is **added up**, including freight, fuel, residential, delivery-area and other surcharges. The package's weight, zone and residential/commercial service come from its UPS Ground freight line.
- **USPS:** one label is one package; its amount is the cost.
- **Which warehouse:**
  - UPS: the shipper account in the tracking number (`1Z` + 6 characters), using the account list in Settings, else the origin ZIP.
  - USPS: the label's origin ZIP.
- **Which zone:**
  - UPS: the zone on the invoice.
  - USPS: labels don't carry a zone, so it's taken from our UPS packages to the same city from the same warehouse. Otherwise it's estimated by distance, using zone boundaries learned from that warehouse's UPS invoices.
- **Left out of "our prepaid shipping"** (counted on the report under *skipped*):
  - shipments billed to a third party or collect;
  - non-Ground UPS services;
  - Alaska, Hawaii, territories and military;
  - voided labels;
  - packages from unknown accounts or ZIPs.

The packages are then totalled by carrier × service × warehouse × zone × weight tier. These totals feed the **zone mix**, the **residential share**, the **company-wide warehouse split**, the **carrier mix**, the **historical cutoff** and the **reality check**.

Each warehouse's **UPS charges** on those packages are also kept, overall and per weight band, in five buckets, for the UPS surcharge ratio (section 7):
- **Freight:** the UPS Ground freight line.
- **Fuel:** fuel surcharge lines (but not the fuel charged on an address correction).
- **Residential:** the residential surcharge.
- **Handling by weight:** additional handling charged for weight alone. On packages billed **over 50 lb**, every additional-handling line counts here too (by size, its demand surcharge, and corrections to it): UPS charges one additional handling per package, and a quote at that weight already includes it.
- **Other:** everything else: additional handling on packages up to 50 lb, large package, other demand surcharges, delivery area (extended, remote), address corrections and their fuel, shipping charge corrections, and so on.

Reports processed before this was added don't have the buckets; the next import or upload does. Names and street addresses are read only to place each package and are never stored. A package's **customer-paid freight** (the export's optional *freight* column: what the customer paid for expedited shipping, the largest on its lines) is kept too. Each counted package is also kept with its order references (customer PO, SO, marketplace, UPS reference 5 as the channel, reference 1, ship reference 1) and its destination state, for the Carrier choice report (section 8). The destination company is kept only for channels ticked as **business** in Settings (none by default), and never when it's the recipient's own name: on other channels that column often holds a person's name, so those packages show as "*channel* customer" instead; they're replaced when the report is re-processed and deleted with it. Each package's tracking number and warehouse are kept for 120 days, so a product's USPS shipments can be traced back to the warehouse that sent them.

## 4. Quote runs (the rate chart)

A quote run asks the carriers for a price at every combination of:
- **warehouse** (Las Vegas, Groveport);
- **zone** 2–8;
- **weight tier** (section 2);
- **service**: USPS Ground Advantage, UPS Ground commercial, UPS Ground residential.

That's about 4,500 prices. Carriers price by ZIP, not by zone, so each zone is quoted to **one destination ZIP**: the ZIP you set, or automatically a ZIP in the city we ship to most in that zone (from the latest cost report). UPS prices are each warehouse's **negotiated** rate, quoted with that warehouse's own account and API credentials.

## 5. Analysis: cutoff and accuracy

**When UPS becomes cheaper than USPS.** For each warehouse, zone and UPS service, the cutoff is the **lightest whole-pound weight from which UPS is cheaper at every heavier weight up to 20 lb**. If USPS is cheaper even once above a weight, the cutoff moves past it. If USPS is always cheaper, there's no cutoff. Sub-pound USPS tiers are compared with UPS's 1 lb price.
- *From the quotes:* using the chart.
- *From our costs:* the same test on the average actually paid, only at weights with at least 3 shipments of each carrier.

**Quote vs actual.** For each cost-report group (carrier, service, warehouse, zone, weight), the quote is compared with the average actually paid:
- **difference %** = (quote − average paid) ÷ average paid;
- **average difference** = the mean of the absolute differences, weighted by the number of shipments.

Differences come mostly from surcharges (delivery area, additional handling) and from fuel surcharge changes since the packages shipped.

## 6. Product quotes

A product is quoted from each warehouse to each zone's destination ZIP, for all three services, with its real weight and box size, so the carrier applies dimensional weight. **Chart** is the rate chart's price at the product's billable weight tier, and **Diff** = (quote − chart) ÷ chart. For UPS, Chart is read at the weight UPS says it billed (see section 2). Quotes over a carrier's limit (USPS 70 lb billable, UPS 150 lb actual weight) aren't requested.

## 7. Blended shipping cost per unit

One expected shipping cost per unit across both warehouses and every zone, for ROIs:

**Blended cost = Σ over warehouses ( warehouse share × Σ over zones ( zone share × cell price ) )**

**Zone share (zone mix):** each warehouse's share of its prepaid shipments per zone, from the latest cost report. For example, Groveport: zone 4 36%, zone 5 16%, …

**Cell price:** for each warehouse and zone, using the product's quotes (the chart price if a quote is missing). Two settings (Settings → **Blended cost method**) decide how:

**1. UPS surcharges (on by default).** Quotes are priced by weight to a typical ZIP, so they don't include surcharges that depend on the box size or the exact address, such as size-based additional handling or delivery area. So each UPS quote is raised by the warehouse's **UPS surcharge ratio** for the product's weight band, from the cost report:

UPS price = UPS quote × (1 + surcharge ratio)

surcharge ratio = other ÷ (freight + residential + handling by weight + fuel)

- It's worked out **per warehouse and weight band** (the reality check's bands), because the charges differ: delivery-area charges weigh most on light packages, size-based handling on big boxes. A band with fewer than 20 UPS packages uses the warehouse's overall ratio, and so does a product with no weight.
- Residential isn't added: the residential quotes already include it. Nor is additional handling on packages over 50 lb: a quote at that weight already includes it, so it counts as *handling by weight* (below the line). This matters for the warehouse's overall ratio, which bands with too few packages use; the 50–150 lb band itself gets no surcharge (next point).
- **No surcharge on the 50–150 lb band.** Products billed over 50 lb are priced at the quote alone. See *Why the 50–150 lb band gets no surcharge* below.
- **UPS quotes already include the fuel surcharge** (on by default). UPS's rating API returns totals with fuel, and the 50–150 lb band, which is nearly all UPS, matching what we paid confirms it. If it's turned off, fuel moves to the top line: ratio = (other + fuel) ÷ (freight + residential + handling by weight).
- The ratio is capped at 60%, so a report with odd adjustments can't run away with the cost.

**2. Carrier choice.**

- **Our actual carrier mix** (the default):

  UPS = residential share × UPS residential + (1 − residential share) × UPS commercial

  cell = USPS share × USPS + (1 − USPS share) × UPS

  The **USPS share** is, in this order:
  1. **The product's own split**, when it had at least **5 prepaid UPS and USPS shipments** last month (from Mango; the same shipments the warehouse share uses). For example 3 USPS and 7 UPS → 30% USPS, from every warehouse. **Collect and third-party UPS shipments are left out:** the customer chose UPS and paid for it, so they say nothing about our carrier choice. Who paid comes from the cost report's UPS invoice lines (*Third Party* or *Collect* in the description). UPS shipments not on an imported cost report yet (UPS invoices lag a few weeks), and counts read before Nov 25, 2026, can't be checked. They're counted at the product's own checked split: if 1 of its 11 checked UPS shipments was ours, 1 in 11 of the unchecked ones is counted as ours (17 unchecked → about 1.5). A product with no checked UPS shipment yet counts them all as ours. The product dialog says which shipments the split used (*From 6 of our shipments last month (1 USPS, 5 UPS)*); its footnote lists the collect shipments not counted and how the not-invoiced ones were counted. The next inventory read after a cost report import sorts them out.
  2. Otherwise, how many of that warehouse's packages in the product's **weight band** went USPS in the cost report. The bands are the reality check's: under 1 lb, 1–5, 5–10, 10–20, 20–50 and 50–150 lb, by the product's **USPS billable weight** (its UPS billable weight if it has no USPS one). That's the package's real weight class, which is what the warehouse picks a carrier by. UPS rounds each side of the box up to a whole inch and bills whole pounds, so a 0.28 lb part in a 9.5 × 6.5 × 1.6 in. box bills 2 lb at UPS; banding by that would put it with the 1–5 lb packages, which go UPS far more often than parts under a pound. The UPS surcharge ratio, though, uses the band of the **UPS** billable weight, the weight UPS charges at. A warehouse needs **20 shipments** in the band for its own split; otherwise the company's split for the band is used. With no shipments in the band at all, the cheaper carrier is used.
     Packages whose customer paid to expedite count here like any order, unless **Leave them out** is chosen for them in Settings (see *Expedited shipments* below).
- **Cheapest carrier:**

  cell = residential share × min(USPS, UPS residential) + (1 − residential share) × min(USPS, UPS commercial)

  Every package goes on the cheaper carrier for that kind of address. This is what shipping *could* cost; the actual mix is what it *does* cost.

The other inputs:
- **Residential share:** the share of that warehouse's UPS shipments that went to homes, from the cost report. With fewer than 50 UPS shipments it uses the company-wide share.
- **A carrier without a price** (over its weight limit, or a failed quote): the other carrier takes all of the cell.
- **Missing prices:** if a cell has no price (over a carrier's limit, or a failed quote), it's left out and the remaining weights are scaled back up to 100%. If less than **80%** of the weighting had a price, the cost is flagged **Incomplete**.

**Range:** the cheapest and most expensive cell among the warehouses used (*nearest zone – furthest zone*).

### Warehouse share

How a product's orders divide between the warehouses, from the first rule that applies:

| # | Rule | Basis shown |
| --- | --- | --- |
| 1 | **5 or more shipments we paid for** (the cost report's period plus newer ones; see below), UPS and USPS: their split. Collect and third-party shipments are left out, and UPS not invoiced yet counts at the product's checked prepaid share (as for the carrier split). | *Own shipments* |
| 2 | **Stocked in one warehouse only**: 100% from there. | *One warehouse* (may understate) |
| 3 | **Stocked in both**: 100% from the warehouse with **most of the stock**, as that's the one that usually ships it. Equal stock uses the company-wide split. | *Most stock* (may understate) |
| 4 | **Not stocked, but 1–4 shipments we paid for**: their split. | *Few shipments* |
| 5 | **No Mango data, or nothing stocked and no shipments**: the company-wide split, each warehouse's share of all prepaid packages in the cost report. | *Company split* |

**A product's shipments.** Every box of every cost report order with the product:
- **The order's products** come from the export's *items_array* (Mango's *Item_ID* is our part number). Mango puts the items, and its one tracking number, on only one box of an order, so **every box of the order** gets them: a box's order is its SO number, else the *ORD…* number in its UPS references. For example ORD3374102 was 2 units of 94772 in 2 boxes at $56.82 each; both count.
- **Orders without items** in the export are looked up on Mango's order search page by SO number after each import (Settings → Mango inventory). Only the SO, tracking number and items are read; the page's address and customer name are ignored.
- **Warranty replacements** (*WARRORD…* references) have no SO and aren't in Mango's orders or inventory pages, so they can't be tied to a product. A setting decides whether they count in the warehouse mixes (Settings → Blended cost method).
- **Newer and collect shipments** come from Mango's inventory page: the ones shipped after the cost report ends (counted once their channel is known, else *Not in a cost report yet*) and collect ones (the report keeps only what we paid for).
- In the Sep–Nov 2026 export, every USPS box and 87% of UPS boxes in the counted channels had items this way; most of the rest were warranty boxes.

The period is the newest cost report's (about 90 days), not last month. A cost report imported before Dec 5, 2026 has no order items: until it's imported again, a product's shipments come from the inventory page alone, as below.

**Placing an inventory page shipment in a warehouse.** Each order on the product's Mango page has a tracking number:
1. If the number is in an imported cost report, that report says which warehouse shipped it. This works for **USPS** and UPS.
2. Otherwise, a UPS number contains the shipper account (`1Z` + 6 characters), and the account list in Settings gives the warehouse.
3. Anything else can't be placed: FedEx, freight, or a label not yet in an imported cost report.

Cancelled orders, orders without tracking, and orders whose items don't include the product (Mango's list can show them) are skipped. Mango's page covers about the last month.

**Stock** is on-hand quantity from Mango: Site 0 is Las Vegas, Site 3 is Groveport, and other sites (Buffalo) are ignored.

### Worked example

A product stocked in both warehouses (Groveport 1,283, Las Vegas 480) with no shipments last month:
1. **Warehouse share:** Groveport has 73% of the stock, so **Groveport 100%**.
2. **Zone mix:** Groveport's own, for example zone 2 8%, zone 3 12%, zone 4 36%, zone 5 16%, zone 6 8%, zone 7 8%, zone 8 12%.
3. **Cell prices** (here with the cheapest-carrier method and no surcharges, home/business weighted): $7.85, $8.23, $8.39, $9.04, $9.04, $10.08, $10.08.
4. **Blended cost:** 0.08×7.85 + 0.12×8.23 + 0.36×8.39 + 0.16×9.04 + 0.08×9.04 + 0.08×10.08 + 0.12×10.08 = **$8.82**.
5. **Range:** $7.85 – $10.08.

**With the actual carrier mix and surcharges**, one cell, Groveport zone 4, for a 3 lb product:
- Quotes: USPS $8.39, UPS commercial $9.10, UPS residential $12.40. Groveport's residential share 25%, its 1–5 lb surcharge ratio 8%, and 60% of its 1–5 lb packages went USPS.
- UPS = 0.25 × 12.40 × 1.08 + 0.75 × 9.10 × 1.08 = 3.35 + 7.37 = $10.72.
- Cell = 0.60 × 8.39 + 0.40 × 10.72 = 5.03 + 4.29 = **$9.32** (cheapest carrier would say $8.39).

### Why the 50–150 lb band gets no surcharge

A quote over 50 lb already carries UPS's additional handling, because UPS adds it for weight alone. We quote at the **billed** weight, so a box billed over 50 lb only because of its size, but weighing less, is quoted with handling UPS never charges it. That over-quote roughly covers the few charges a heavy-band quote doesn't include: large-package surcharges on oversized boxes, and address corrections.

The reality check (cost report Aug 10 – Nov 20, 2026, live quote run of Nov 23, 336 shipments in the band) bore this out:

| 50–150 lb band | Difference from what we paid |
| --- | --- |
| No surcharges | +2.6% |
| Surcharge ratio, all charges but residential, fuel and handling by weight | +29.5% |
| Also counting all handling over 50 lb as quoted | +16.5% |
| **No surcharge for this band (current)** | about +2.6% |

So bands from 50 lb up get no surcharge, whatever the cost report shows. If the reality check later shows this band well **under** what we paid, revisit it: for example, if more oversized boxes start shipping.

### Known limits

- **Products that ship from one warehouse** (rules 2 and 3) ship every order from there, including customers the other warehouse would normally serve. The estimate uses that warehouse's usual zone mix, which leans toward its nearby zones, so the cost **may be low**. These are flagged *may understate*.
- **A month of orders** is thin for slow movers; they fall back to stock.
- **UPS surcharges** are added as one ratio per warehouse and weight band, except 50–150 lb, which gets none (see above). Within a band, a big box pays more handling than a small one, and an address in a delivery area pays more than one in a city. USPS nonstandard fees (longest side over 22" or 30", over 2 cubic feet) are already in live USPS quotes, which are priced with the box. They're added from the product's box size only where they're missing: rate-chart prices (no box) and Mango's USPS costs.
- **The carrier mix** is a warehouse's habit at a weight, not this product's. A product sold mostly through a retailer that requires UPS will cost more than shown.
- **USPS cubic pricing** for small, dense parcels isn't modelled.

### Expedited shipments (customer-paid freight)

By default we ship free; a *freight* amount over $0 on an order in the cost report means the customer paid to expedite it. Settings → Blended cost method → **Shipments the customer paid to expedite** sets how these packages count:

| Method | Carrier mix and product's own split | Blended cost | Reality check |
| --- | --- | --- | --- |
| **Net of customer payment** (default) | Counted like any order | Less what customers paid per shipment (below) | Both columns net of what customers paid |
| **Full cost** | Counted like any order | At what the carrier charged | Both columns at full cost |
| **Leave them out** | Left out (they still count for the zone mix, residential share and warehouse split) | At what the carrier charged | Left out of both columns |

**Net**: what customers paid per shipment is taken off the product's cost (never below $0), in this order:
1. **From the product's own shipments** when at least **5** of them we paid for are in a cost report: what customers paid on them ÷ how many. For example 3 of 6 expedited at $8 → $4.00 off.
2. **From its channels last month:** each channel's share of the product's shipments (counted channels, not collect; placed in a warehouse or not) × what that channel's customers paid per package at the product's weight, from each warehouse by the warehouse split. A channel's rate is from its packages at that warehouse and weight band when it has 20 or more there, else its packages in the band at any warehouse (20 or more), else all of its packages. A channel not in the cost report takes the warehouse's rate (next rule) for its share. Example, 00040R: 2 EBAY shipments at $0.00 and 1 STEELMAN-WEB at $1.72 → $0.57.
3. **Otherwise, from its warehouses' packages at its weight:** what customers paid on all of that warehouse's packages in the product's weight band (the carrier mix's band) ÷ all of the band's packages, weighted by the warehouse split. A warehouse with fewer than 20 packages in the band uses the company's band.

Expedited orders are a channel habit, which is why rule 2 goes by channel. Las Vegas under 1 lb, ticked channels, Sep 14 – Nov 28, 2026:

| Channel | Packages | Expedited | Customers paid per package |
| --- | --- | --- | --- |
| AMAZON-MERCH | 991 | 0.2% | $0.02 |
| EBAY | 752 | 0% | $0.00 |
| WALMART-EC-MER | 366 | 0% | $0.00 |
| STEELMAN-WEB | 210 | 58% | $1.72 |
| DICKIES-DS-ECOM | 202 | 45% | $5.30 |
| All ticked channels | 2,529 | 9% | $0.58 |

The drill-down's by-channel table shows each channel's figure (*Paid to expedite / pkg*).

The product dialog shows the carrier cost, what came off and where it came from. The cells table shows carrier costs before it comes off.

**What the data showed** (cost report Sep 14 – Nov 28, 2026): 378 prepaid packages were expedited, 2.5% of packages and 1.5% of spend. All went by ground (USPS Ground Advantage or UPS Ground), on the same carrier as the channel's other orders, at about our usual cost for the warehouse, zone and weight ($10.49 against $10.17). Customers paid $8.05 of that on average: $6.89 of $7.20 on USPS, $10.47 of $17.54 on UPS. Most come from DICKIES-DS-ECOM (43% of its orders), STEELMAN-WEB (23%) and AMAZON-MERCH (5%).

### Channel filter (optional)

With **Only count selected channels** on (Settings → Blended cost method), everything above is worked out from the newest cost report's packages in the ticked channels only (a package's channel is its UPS reference 5, else its Customer_Number from Mango, which match whenever both are there; the marketplace column isn't used; no channel = left out): zone mix, residential share, company warehouse split, carrier mix per weight band, and the UPS surcharge ratio (from those packages' own charges). A product's own shipments count only from ticked channels (its cost report channel; for one not in a cost report yet, the channel the report pairs with its marketplace). If none of the ticked channels is in the report, the filter isn't applied. The reality check and the Carrier choice report use the same packages. Off, or with nothing ticked, every prepaid package counts.

## 8. Reality check

This checks the **method**, not each product. It uses the newest processed cost report and the newest finished quote run (live preferred; a run still going, cancelled or failed is skipped). For each billed-weight band (under 1 lb, 1–5, 5–10, 10–20, 20–50, 50–150 lb) it compares, for the cost report's own shipments:
- **Paid:** the average actually paid per package.
- **At our carrier mix:** for each shipment's billed weight, the chart price blended with the company-wide warehouse split, each warehouse's zone mix, residential share and **carrier mix** at that weight, plus UPS surcharges when they're on. Then averaged over the band's shipments.
- **If cheapest carrier:** the same, but every package on the cheaper carrier.
- **Carrier choice cost:** (at our carrier mix − if cheapest carrier) × the band's shipments: what shipping the way we did cost over always taking the cheaper carrier, at quoted prices. The card adds the bands up and scales it to a month (× 30 ÷ the report's days). Some of it can't be avoided: retailer routing guides that require UPS, and packages too large for USPS.

**Expedited packages** (the customer paid freight) count in both columns the same way, per Settings: with **Net**, *Paid* is each package's cost less what its customer paid, and the model takes off what customers paid per package at that weight; with **Full cost**, both are at full cost; with **Leave them out**, they're in neither. The card says which, and how many. With the channel filter applied, both columns use the counted channels' packages only.

**Difference %** = (method − paid) ÷ paid. The overall figure, shown in the badge, is the shipment-weighted average of the absolute differences **for the method chosen in Settings** (marked *used*). The footer row gives it for both methods. **Within 10%** means the method is reliable enough for ROI decisions. Bands with fewer than 20 shipments aren't judged.

**Reading it:**
- Both columns low: the quotes miss charges. Check that UPS surcharges are on and the note under the table shows each warehouse's ratios.
- *At our carrier mix* close to *Paid* but *If cheapest carrier* well below: the prices are right, and the gap is carrier choice.
- One band off: look at what's special about it, for example additional handling on 50 lb+ boxes or retailer drop-ships under 3 lb.

### Carrier choice report (per package)

The **Carrier choice** tab prices each package of the newest cost report on both carriers from the same quote run:
- **UPS quote:**
  - a UPS package: its own service (residential or commercial) at the weight UPS billed;
  - a USPS package: the warehouse's residential/commercial blend (its residential share) at its actual weight rounded up to a pound;
  - either way × (1 + the warehouse's UPS surcharge ratio for that weight band), as in section 7.
- **USPS quote:** Ground Advantage at the package's actual weight tier (4/8/12/15.99 oz, then whole pounds). For a USPS package, that's the tier it was labelled at.
- **Extra** = the quote on the carrier used − the quote on the other carrier, when that's more; otherwise 0. A package with no quote on either carrier (a weight over the quoted range, or a zone without a quote) isn't priced and isn't counted.
- **Expedited:** a package whose customer paid for expedited shipping (the cost report's *freight* column over $0) is never counted: its Extra is 0, because the customer chose the service.
- **USPS nonstandard fee:** when the package's order holds one product whose box pays the fee, it's added to the USPS quote and, for a USPS package, to what we paid. Neither Mango's USPS cost nor the rate chart includes it.
- The weight band is the package's actual weight (else billed).

Example: a 0.6 lb UPS residential package from Las Vegas to zone 5. UPS 1 lb residential quote $10 × (1 + 20% surcharge ratio under 1 lb) = $12; USPS 12 oz quote $6. Extra = $6.

**Compared with the reality check's carrier choice cost:** both compare quotes, not what was paid. The reality check prices each weight at the warehouse split, zone mix and residential share, then multiplies by the band's shipments; this report uses each package's own warehouse, zone, service and weight. The totals are close but don't match. USPS dimensional weight above one cubic foot isn't applied (package sizes aren't in the cost report), so the USPS quote can understate large, light boxes.

### Method changes

| Date | Change | Why |
| --- | --- | --- |
| Dec 5, 2026 | A product's UPS billable weight, and the chart price it's compared with, is the weight **UPS billed** in its quote. Before, it came from the standard ÷139 size rule. | Our account's dimensional rules are more generous: 41561 is 61 lb by ÷139, but UPS bills it at 39 lb, so its chart price was 2.5–4.5 times what we pay. |
| Dec 5, 2026 | A product's shipments come from the **cost report's orders** (every box of each order with the product, over the report's period), plus the inventory page's newer and collect ones. Orders the export has no items for are looked up on Mango's order search. | The inventory page lists one box per order and only last month, so multi-box orders were under-counted (ORD3374102: 2 boxes, 1 counted), and products with a few orders a month fell back to stock or the company split. |
| Dec 5, 2026 | A setting for **warranty replacements** (WARRORD orders): counted in the warehouse mixes (default) or left out. | They can't be tied to a product (not in Mango's orders), and some may prefer to leave them out of the mixes. |
| Dec 5, 2026 | Shipments too new for the cost report with no known channel show as *Not in a cost report yet*, not *Other channel*. | They weren't from another channel; their channel just wasn't known yet. |
| Nov 24, 2026 | The Salsify push adds the **cheapest carrier** as the 3rd value, before the date. | Requested, so the carrier can be used in Salsify. |
| Nov 24, 2026 | **Carrier choice report:** each package priced on both carriers, with its order references. | The shipping team needs the orders behind the carrier choice cost, not just the total. |
| Nov 23, 2026 | Carrier choice can be **our actual carrier mix** (now the default) or the cheapest carrier. The reality check shows both, and the carrier choice cost. | Cheapest carrier was 15–26% under what we paid for packages under 10 lb: many light packages go UPS (retailer orders, among others). The actual mix landed within 4%. |
| Nov 23, 2026 | UPS quotes raised by each warehouse's **surcharge ratio** per weight band, from the cost report. | About a third of UPS spend is charges other than freight; quotes priced by weight to a typical ZIP leave out size- and address-based ones. |
| Nov 23, 2026 | On packages over 50 lb, all additional handling counts as already quoted. | UPS charges one additional handling per package, and the quote over 50 lb has it. |
| Nov 23, 2026 | The carrier split's weight band comes from the USPS billable weight, not UPS's. | A 0.28 lb part that UPS bills at 2 lb was being treated as a 1–5 lb package (Las Vegas: 43% USPS) instead of an under-1 lb one (88% USPS). |
| Dec 2, 2026 | With **Net**, a product with fewer than 5 of its own shipments in a cost report gets what customers paid by **its own channels**, not the warehouse average. | Expedited orders come almost all from a few channels (DICKIES-DS-ECOM $5.30 a package, EBAY $0.00); the warehouse average gave an eBay product $0.60 off it never earns. |
| Dec 2, 2026 | A setting for **expedited** packages: net of what the customer paid (default), full cost, or left out of the carrier mix and the reality check. | In the Sep–Nov export they all went by ground on the usual carrier at about our usual cost, and customers paid about 77% of it, so leaving them out only shrank the sample. |
| Dec 2, 2026 | The reality check leaves expedited packages out of *Paid* too, and the channel filter isn't applied to a report imported before USPS labels got their channel. | *Paid* still counted expedited UPS packages the model no longer priced, and an old report with the new channel names counted only those channels' UPS packages (00040R briefly read $16.02). |
| Dec 2, 2026 | A channel is UPS reference 5, else Mango's Customer_Number (no longer the marketplace). | One name per customer: Amazon's USPS labels and UPS packages are both AMAZON-MERCH. |
| Dec 2, 2026 | Destination company kept only for channels ticked as business (Settings); every other package shows as "*channel* customer". Companies stored before were cleared. | Some commercial labels carried a person's name; no personally identifiable information is kept. |
| Dec 2, 2026 | Packages whose customer paid for **expedited** shipping (the export's *freight* column) are left out of the carrier mix and a product's own carrier split, and never flagged in the Carrier choice report. | The customer chose the service, so it says nothing about our carrier choice. |
| Dec 2, 2026 | Optional **channel filter** (Settings): only the ticked channels' packages and orders feed the model, the reality check and the Carrier choice report. Off by default. | Some customers ship prepaid on our account under agreements that dictate the carrier, which skewed the carrier mix (Groveport under 1 lb: 39% USPS, mostly from retailer channels that always go UPS). |
| Nov 30, 2026 | The warehouse split also uses only the shipments we paid for. | The analysis is for our own shipping; a retailer's collect orders can come from a different warehouse than ours. |
| Nov 30, 2026 | UPS shipments not yet invoiced count as ours only at the product's checked prepaid share. | 06103 still priced 95% UPS: 17 Home Depot shipments from the last week weren't invoiced yet and were all counted as ours. |
| Nov 25, 2026 | A product's own carrier split leaves out **collect and third-party UPS** shipments; the dialog shows them apart. | Customers who ship collect choose UPS themselves, so counting them made products look like they ship on the wrong carrier. |
| Nov 23, 2026 | A product with 5+ UPS/USPS shipments last month uses its own carrier split. | Its own history beats the warehouse's habit at its weight, for example for parts sold mostly through retailers that require UPS. |
| Nov 23, 2026 | No surcharge on the 50–150 lb band. | The band matched what we paid without surcharges (+2.6%) and overshot with them (+16.5% to +29.5%). |

## 9. API Report

- **Counting:** every request sent to UPS or Endicia is counted, including retries and failed attempts, because that's what the carriers count. The counts are per day (Pacific time), per account, per source (quote runs, Products runs, Product quotes, Settings tests) and per outcome:
  - *ok*;
  - *throttled*: HTTP 429/503, or no answer in time;
  - *error*.
- **Average daily volume** = rate requests ÷ calendar days in the period.
- **Per active day** = rate requests ÷ days that had at least one request.
- **Peak day:** the day with the most rate requests.
- **Estimated days:** before recording started, days are estimated from the live quote runs and Products runs still stored, at one request per saved quote.

## 10. Salsify push

Each product's blended cost is written to the chosen Salsify property as four values: **[cost to the cent, note, cheapest carrier, date pushed]**.
- **The note:** `OK: <basis>`, or every issue with the price, such as incomplete, may understate, or a fallback split.
- **Cheapest carrier:** the carrier with the lower average price for the product, over the same orders as the blended cost (the warehouse split × each warehouse's zone mix), counting only warehouse/zone cells priced on both carriers. USPS is the Ground Advantage quote; UPS is the residential/commercial blend (the warehouse's residential share) plus the UPS surcharge ratio, as in section 7. `Unknown` when no cell has both prices. It's the carrier that's cheaper on average, so a product can still be cheaper on the other carrier to some zones; it doesn't depend on the carrier method chosen in Settings.
- **Which run:** values come from the newest **completed live** Products run.
- **When it writes:** only when the cost, the note or the cheapest carrier changed since the last push.

## 11. Rounding and dates

- **Prices:** calculations use full precision; results are rounded to the cent when shown, stored or pushed. Percentages are shown to one decimal.
- **Days:** midnight to midnight, Pacific time (America/Los_Angeles), for schedules, the API Report and push dates.
