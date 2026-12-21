For managers of the Shipping Rates Generator: people with its **Manage tool settings** permission, and Super Admins. Everything here is on the **Settings** tab.

## Who can do what

| Permission | Lets someone |
| --- | --- |
| Access to the tool | See the Analysis, Product quote, Products, Carrier choice, Cost reports and Quotes tabs, look up a product's quote, and download exports. |
| **Shipping Rates Generator: run reports & pull data** | Start, retry and stop **quote runs** (Quotes) and **Products runs** (Products → Run now); **import a cost report from Mango, upload one, or delete one** (Cost reports; only their own unless they also manage settings); **read inventory now** (Products). Scheduled runs and imports run regardless. |
| **Shipping Rates Generator: manage tool settings** | The Settings and API Report tabs, schedules and connections, and **Push now** to Salsify. |

Give these in **Admin → Roles**. When this was added, every role with access to the tool was given **run reports & pull data**, so nothing changed until you remove it. API keys and passwords are encrypted when saved and never shown again; leave a secret box blank to keep the saved value.

## Weekly schedule

Six jobs keep the numbers current. Each has its own card in Settings, with its own day, time and time zone. The **Weekly schedule** card at the top of Settings lists them in the order they next run. It shows how long each took last time and when it's expected to finish, and it updates as you edit the cards (Save to apply).

| Settings card | What it does | Typical length |
| --- | --- | --- |
| **Products (Salsify list)** | Live quotes for every product on the list (42 each) | 1–2 days for thousands of products |
| **Mango cost import** | Imports the last 90 days of what we paid | Minutes |
| **Scheduled quote run** | Refreshes the rate chart | About an hour |
| **Mango inventory** | Reads each product's stock and recent shipments from Mango | Under an hour |
| **Push blended cost to Salsify** | Writes the blended cost to Salsify | Minutes |
| **USPS zone chart** | Refreshes each warehouse's USPS zones from USPS (monthly by default) | Under a minute |

The rules that matter:
- **Don't let the Products run overlap the Scheduled quote run.** Both call UPS and would slow each other down.
- **Run the push after the Products run finishes.** The push uses the newest **completed** Products run, the newest cost report and the latest Mango inventory read. If the Products run is still going, the push uses the previous week's run.
- **Run Mango inventory overnight if you can.** It reads every product's page from Mango.

The card shows an amber warning when any of these is broken, or when a job is turned off.

*Example, for a Wednesday 1:30 PM review:*
- Products (Salsify list): Friday 5:00 PM (finishes around Sunday);
- Mango cost import: Saturday 8:00 PM;
- Scheduled quote run: Sunday 6:00 PM;
- Mango inventory: daily, overnight;
- Push blended cost to Salsify: Wednesday 6:00 AM.

## Rates source

Choose **Simulated** (placeholder prices, for trying the tool) or **Live** (real UPS and Endicia rates). Every run and quote made in simulated mode is labelled *Simulated rates* everywhere.

![Rates source](images/rates-source.jpg)

Switch to **Live** only once every quoting UPS account and Endicia test successfully.

## Warehouses, UPS accounts and destinations

- **Warehouses**: the origins quotes are pulled from, and the groups history is reported by.
- **UPS accounts → warehouse**: the UPS invoice rarely shows the origin, so each package is placed by its shipper account (the 6 characters after `1Z` in the tracking number). Add each account and its warehouse. Tick **Quote with** on the account each warehouse's live quotes should use, so negotiated rates match what that warehouse pays.
- **Quote destinations**: carriers price by ZIP, not zone, so each zone is quoted to one ZIP. Leave a box empty to use the automatic choice (a ZIP in the city we ship to most in that zone).
- **USPS zone chart**: the USPS zone from each warehouse's 3-digit ZIP prefix to every other prefix, read from USPS's online Domestic Zone Chart (postcalc.usps.com). No file is needed: press **Refresh from USPS**, or let the schedule do it. With it:
  - cost reports that carry the destination ZIP (a `DestinationZip` column; only its first 3 digits are kept) give every USPS label its real USPS zone, and place it in a UPS zone by the same prefix;

    Mango's Ship Cost History export includes `destinationzip`, so imports from Mango pick it up with no setup. Only US ZIPs are used: a package whose `destinationcountry` is another country (a Canadian, Belgian or Chinese postal code, for example) keeps no prefix. A ZIP that lost its leading zero in Excel (`2134`) is read as `02134`. Names, addresses, phone numbers and emails in the export are never stored.

    Reports imported before Mango added the column have no ZIPs, and uploaded files aren't kept. To give past weeks real USPS zones, re-import that date range with **Import from Mango**.

  - quote runs also quote USPS Ground Advantage at each USPS zone 2–8 (about 20% more quotes), shown as *USPS by USPS zone* on the Quotes tab;
  - the Carrier choice report prices USPS labels at their USPS zone.

  **Refresh from USPS** reads each warehouse's current chart and reports how many destination prefixes changed zone. A warehouse USPS can't answer for keeps its previous zones. The server needs outbound HTTPS access to postcalc.usps.com.

  **Refresh automatically** runs it on a schedule: monthly on a day you pick (1st–28th, default the 2nd at 3 AM Pacific) or weekly. USPS changes zones rarely, so monthly is enough. If every warehouse fails, it tries again at the same hour each day until it works. It's listed in the **Weekly schedule** card with the other jobs. Save settings to apply a schedule change.

  Process the cost report again (or re-import it from Mango) after a refresh that changed zones. A chart not refreshed for over a year is flagged.
- **USPS / UPS quotes up to (lb)**: the heaviest weight quoted per carrier.

![UPS accounts, each with its own API credentials](images/ups-accounts.jpg)

## UPS API credentials (one set per account)

UPS returns an account's rates only to that account's own API app, so **every account that quotes needs its own credentials**. Accounts used only to place invoice lines (not ticked under *Quote with*) don't need any.

For each quoting account:

1. Sign in to developer.ups.com with the UPS profile that owns the account. Create an app with the **Rating** product, and link it to that account number (its billing account number).
2. Copy the app's **Client ID** and **Client secret**.
3. In **UPS accounts → warehouse**, click **Set credentials** on the account's row, paste both, and click **Save & test this account**. A good result shows a *negotiated* price for that account.

![Entering one account's credentials](images/ups-credentials.jpg)

- Credentials are encrypted when saved and never shown again: the row shows **Saved (…a38d)**, the last 4 characters of the client ID. To replace one value, type the new one and leave the other blank. **Remove credentials** deletes both.
- The **API credentials** badge is amber (**Not set**) on a *Quote with* account without credentials. In **Live** mode a warning above the table names the accounts still missing.
- If you rename or remove an account row, its credentials are removed with it.

The **UPS API** card holds what's shared by every account: the **Environment** (production or the UPS test site) and the **Rating API version**. **Save & test every warehouse** runs one live quote per warehouse with its quoting account.

![UPS API: shared options](images/ups-api.jpg)

| Message | Fix |
| --- | --- |
| *UPS account X has no API credentials* | Set credentials on that account's row, or tick a *Quote with* account that has them. |
| *UPS token request failed for account X (401)* | The client ID or secret is wrong, or the secret was regenerated. Enter the current ones. |
| *list rate only … No negotiated rate came back* | The app isn't linked to that account number at developer.ups.com, or the account has no negotiated rates. |

## Endicia (USPS) API

- **Endicia (USPS) API**: the Label Server **Requester ID**, **Account ID**, **Pass phrase** and, for production accounts, the **Endpoint URL** Endicia support gives you.

![Endicia (USPS) API](images/endicia.jpg)

Click **Test** on the card after saving.

## Scheduled quote run

![Scheduled quote run](images/scheduled-quote-run.jpg)

Set the **Frequency**, **Day**, **Start at** time and **Time zone** (for example weekly, **Monday at 1:00 AM Pacific**) so the Analysis always has current rates, and how many scheduled runs to keep. A run is paced and retries automatically if UPS throttles it.

## Mango cost import

![Mango cost import](images/mango-import.jpg)

Enter the **Mango export URL**, the **Date range** (days back from today, for example 90) and the schedule (for example weekly, **Monday at 12:00 AM**). **Keep this many automatic imports** removes older automatic reports; uploaded reports are kept.

## Mango inventory

The blended shipping cost needs to know where each product ships from. Mango has no API, so the tool reads each product's page on Mango's inventory lookup (*current_inventory?it=<item>*), the same page you see in the browser. From it, it takes:
- **stock** per site;
- **last month's orders with the item**. Each tracking number is matched to the warehouse that shipped it: from the imported cost reports (which record every USPS and UPS package's warehouse), else, for UPS, from the shipper account in the number and the account list above. Labels shipped after the newest imported cost report aren't placed until the next import.

![Mango inventory settings](images/mango-inventory.jpg)

- **Mango inventory page**: the page address without `?it=…`.
- **Mango site for each warehouse**: the site number Mango shows. Las Vegas is *Site 0: Montessouri* and Groveport is *Site 3: Ohio*. Sites not listed (Buffalo) are ignored.
- **Schedule**: daily at 2:00 AM by default. It reads every product on the Products list, 3 at a time.
- **Read all inventory now** (in this card) or **Read inventory now** (Products tab) starts a full read straight away, without waiting for the schedule. It runs in the background; the Products tab shows its progress and any items that couldn't be read.
- **Save & test**: reads one item and shows what was found (stock per warehouse, shipments by warehouse).

**A product's shipments come mainly from the cost report's orders**, not this page: every box of each order with the product, over the report's period. The inventory page adds the shipments too new for the newest cost report and the collect ones, and gives stock.

**Look up orders the cost report has no items for** (on by default): after each cost report import, orders whose items the export didn't carry are looked up on Mango's order search page (*search?search=<SO>*), up to 1,000 per report, 4 at a time, in the counted channels only. Only the SO, tracking number and items are read; the order's address and customer name are never read or kept. The report's summary records how many were looked up, found and failed. Warranty orders aren't in Mango, so they're never looked up.

If Mango's page layout changes, the item is recorded as **couldn't be read** (listed on the Products tab), not as zero stock. The item keeps its last good figures until a read works again. Cancelled orders and orders without a tracking number are skipped. FedEx and freight shipments can't be placed in a warehouse, so they're counted separately and not used for the split.

## Blended cost method

How the blended cost, the Salsify push and the reality check pick a carrier and price UPS. Both settings use the newest processed cost report.

| Setting | What it does | Default |
| --- | --- | --- |
| **Carrier choice: Our actual carrier mix** | Each warehouse's packages at a weight band split between UPS and USPS the way the cost report shows it really shipped them. Matches what we pay. | On |
| **Carrier choice: Cheapest carrier** | Every package on the cheaper of UPS and USPS. What shipping could cost if carrier choice were perfect; usually below what we pay. | |
| **Add UPS surcharges to UPS quotes** | Raises each warehouse's UPS quotes by its surcharge ratio for the product's weight band, from the cost report: size-based handling, delivery area, address corrections and so on, as a share of what quotes cover. Products billed over 50 lb get none (their quotes already cover it; see the methodology page). | On |
| **UPS quotes already include the fuel surcharge** | Leave on. Turn off only if a live UPS quote comes back without fuel; fuel is then added from the cost report too. | On |
| **Shipments the customer paid to expedite** | **Net of customer payment:** counted like any order, less what customers paid (the cost report's *freight* column), worked out from the product's own shipments, else its channels, else its warehouse. **Full cost:** counted like any order. **Leave them out:** out of the carrier mix and the reality check. See the methodology page. Changing it changes the cost pushed to Salsify for products with expedited orders. | Net of customer payment |
| **Only count selected channels** | Only the ticked channels' packages and orders shape the blended cost (below). | Off |
| **Count warranty replacements (WARRORD orders)** | Whether warranty boxes count in each warehouse's zone mix, carrier mix and UPS surcharges, and in the reality check. They can't be tied to a product (not in Mango's orders or inventory pages), so they're never a product's own shipments. Needs a cost report imported since Dec 5, 2026. | On |
| **Add USPS nonstandard fees to USPS prices** | USPS Ground Advantage's nonstandard fees, from each product's box size (Salsify): one length fee (longest side over 22" up to 30", or over 30") plus a volume fee over 2 cubic feet (3,456 in³). Live Endicia quotes already include them (they're priced with the box), so they're added only where they're missing: rate-chart prices used when a live quote is missing, and Mango's USPS costs in a product's own shipments and the Carrier choice report. The three amounts are editable; changes apply without new quotes. The $4.00 fee for nonstandard characteristics (tubes, rolls, unboxed items) isn't modelled: we don't ship those. | On: $4.50, $10.00, $21.00 |

The reality check on the Products tab shows both carrier choices either way, marks the one in use, and shows each warehouse's surcharge ratios (overall and per weight band) under the table.

### Only count selected channels

Some customers ship **prepaid on our account** under agreements that dictate the carrier: retailer routing guides that require UPS even for a 0.2 lb part. Their packages make UPS look like our habit at that weight and raise the blended cost of everything else. Turn this on and tick the channels whose shipments should shape the cost (for example AMAZON-MERCH, EBAY, WALMART-EC-MER).

- **A channel** is a package's UPS reference 5 (such as LOWES-SFL), else its *Customer_Number* from Mango (such as AMAZON-MERCH or EBAY on USPS labels); the two always match when both are there. The marketplace column isn't used. The checklist lists every channel in the newest cost report with its USPS and UPS packages and USPS share, so retailers that always go UPS stand out.
- **What it changes:** only the ticked channels' packages feed the zone mix, residential share, warehouse split, carrier mix and UPS surcharge ratios; only their orders count as a product's own shipments; the reality check and the Carrier choice report use the same packages; the drill-down marks the rest *not counted*.
- **Packages with no channel** never count while it's on.
- **A product's own shipments** take their cost report channel. One not in a cost report yet (a recent UPS shipment) takes the channel the cost report pairs with its marketplace (for example Homedepot → THD-ECOMM).
- **After the channel change, import the cost report again before relying on the filter.** A report imported earlier has no channel on its USPS labels; the filter isn't applied to it (every package counts) and the Products page says so.
- **If none of the ticked channels is in the cost report** (for example names ticked before Dec 2, 2026, such as *Amazon*), the filter isn't applied and the Products page says so: re-tick the channels.
- **Off** (or on with nothing ticked): every prepaid package counts, as before.

It needs cost reports imported since Dec 2, 2026 (packages kept one by one, with their charges): until the newest one is imported again, the reality check and the product details say the filter isn't applied yet, or that the surcharge ratios still use every package. Products read from Mango before Dec 2 need **Read inventory now** for their own shipments to be filtered.

Changing these changes every product's blended cost, so the next Salsify push rewrites most products. Reports processed before the surcharge breakdown was added have no ratio: the reality check says so, and the next Mango import (or a fresh upload) fixes it.

## Destination companies (privacy)

The Carrier choice report shows who each package went to. So that no person's name is stored, the cost report's destination company is kept **only for the channels ticked here**: tick channels that deliver to businesses (stores, contractors, distributors). Every other package shows as "*channel* customer" (for example "EBAY customer" or "LOWES-SFL customer"), or "Customer" without a channel. Nothing is ticked by default.

The list is the channels in the newest cost report, with their USPS and UPS packages. A change takes effect when the next cost report is imported (Import from Mango, or upload it again). Don't tick a channel that delivers to homes, even if it's a retailer: its labels can carry the customer's name.

## Push blended cost to Salsify

Each product's **blended shipping cost** is written to a Salsify property on a schedule (weekly, Monday 6:00 AM Pacific by default), so it's on the product record for ROIs and channel pricing. **Push now** on the Products tab runs it on demand.

![Push blended cost to Salsify](images/salsify-push.png)

### What's written

One Salsify property gets four values per product, always in this order:

| # | Value | Example |
| --- | --- | --- |
| 1 | The blended cost, amount only | `17.12` |
| 2 | A note: `OK: …` with how the warehouse split was decided, or every issue with the price | `OK: from 13 of our UPS shipments last month: all Groveport, OH` |
| 3 | The cheapest carrier for the product: `USPS` or `UPS` (`Unknown` if no zone has both prices) | `USPS` |
| 4 | The date it was pushed (Pacific) | `2026-11-23` |

The note and carrier are never empty, so the cost is always the 1st value and the date the 4th. Products pushed before the carrier was added are written again on the next push. Possible issues, joined with "; ":

| Note | Meaning |
| --- | --- |
| `Incomplete: only 62% of orders priced …` | Some zones are over a carrier's weight limit or failed to quote. The cost is still pushed, from the zones that were priced: check it. |
| `Stocked in Las Vegas, NV only; may understate` | One warehouse stocks it, so it ships everywhere from there; the estimate uses that warehouse's usual zone mix (the simple version). |
| `Stocked in both; ships from Groveport, OH (most stock); may understate` | Both warehouses stock it, and too few shipments to use its own split: the warehouse with most of the stock is assumed to ship it. |
| `No Mango data: company-wide split` | Mango couldn't be read for this item; the company-wide Las Vegas/Groveport split is used. |
| `No stock or shipments in Mango: company-wide split` | Mango shows no stock and no shipments last month. |
| `Few shipments (2)` | Fewer than 5 shipments last month and no stock in Mango: the split comes from those few shipments. |

### Set it up

1. **In Salsify**, create a **text** property that **allows multiple values**, for example *Blended Shipping Cost*.
2. **Check whose key is used.** Writes use the Salsify key chosen under **Settings → Products (Salsify list) → Scheduled runs use the Salsify key of**. A manual push or test uses your own key if you have one. That person needs **edit rights** on products in Salsify.
3. **In Settings → Push blended cost to Salsify**, enter the property's ID exactly as Salsify shows it, and a part number from the Products list. Then click **Save & test**. It checks:
   - the property exists, is text and allows multiple values;
   - the four values that part would get.

   Under the buttons it then says **Ready to write**, or **Can't write yet:** with the reason.
4. **Click Write this one product.** It writes that part for real, reads it back from Salsify and confirms the values match. Look at the product in Salsify to see them. You can click it without testing first; if something isn't right, it says exactly what.
5. **Turn on Push automatically** and Save. The schedule fields set when it runs.

**Push all to Salsify now** (in the Settings card) or **Push now** (Products tab) runs a full push straight away, without waiting for the schedule. Only changed values are written. It runs in the background; the Products tab shows its progress and results.

### Each push

- **Which products:** every product in the **newest completed live Products run**. Cancelled and failed runs only hold the products they got through, so they're skipped: the push uses the last run that finished.
- **Only changed values are written.** A product is written when its cost (to the cent) or its note changed since the last push; otherwise it's left alone, date included. To re-write one product anyway, use **Write this one product**.
- **Never simulated prices.** It won't run while the tool is in simulated mode, and simulated Products runs are never used.
- **The Products tab shows the last push:**
  - **written**: the value changed and was saved to Salsify;
  - **unchanged**: same cost and note as last time, so nothing was sent;
  - **skipped**: not quoted (missing weight or size in Salsify), or no zone could be priced;
  - **failed**: Salsify refused it.

  Open *products not written* for each reason.

![Salsify push on the Products tab](images/salsify-push-card.png)

### Troubleshooting

| Message | Cause | Fix |
| --- | --- | --- |
| Salsify has no property "…" | The ID doesn't match a Salsify property | Copy the property ID from Salsify exactly (it's case-sensitive). |
| "…" is a number property … use a text property | The property is numeric, but the note and date are text | Use a text property that allows multiple values. |
| Check it: it holds a single value … | The property only keeps one value | Allow multiple values on the property in Salsify. |
| The tool is in simulated mode … | Rates source is Simulated | Switch to Live once UPS and Endicia test successfully. |
| … isn't in the Products run of …, the newest completed live run | The part isn't on the Salsify list, or was added after that run finished | Check the part is on the list; run Products again and let it finish. |
| There's no completed Products run … | Every Products run so far was cancelled or failed (or simulated) | Run Products in live mode and let it finish. |
| … wasn't quoted: … | Missing weight or size in Salsify | Fill in the weight and box size in Salsify; run Products again. |
| No zone could be priced, so there's no cost | Every quote failed (e.g. over every carrier's limit) | Check the product's weight and size; see its quotes on the Products tab. |
| The Salsify key can't edit product … | That user's key has read-only rights | Give the user edit rights in Salsify, or choose another user's key under Products. A push stops after a few of these. |
| Product … isn't in Salsify | The part number doesn't match a Salsify product ID | Check the product ID in Salsify. |
| Written, but Salsify now shows … | Salsify changed the values on save (e.g. a single-value or numeric property) | Fix the property as above. |

Salsify throttling and temporary errors are retried automatically; a product that still fails is listed with the reason and tried again next push.

## Salsify (product lookup) and the Products list

![Salsify](images/salsify.jpg)

- **Salsify (product lookup)**: the **Organization ID** and the property names for shipping weight and box size, plus the **UPC** properties used as a fallback when the shipping ones are missing.
- Each person uses **their own** Salsify API key (My Profile) for Product quote lookups.

![Products (Salsify list)](images/products-list.jpg)

- **Products (Salsify list)**: the list whose products are quoted on the Products tab. Paste the list's address or its ID (`s-…`). Choose whose Salsify key **scheduled runs use**, the schedule, and how many runs to keep.
- Each product gets 42 quotes (2 warehouses × 7 zones × 3 services), so a big list takes a while; progress shows on the Products tab.

## API Report

The **API Report** tab (managers only) shows how many requests the tool sends to UPS and Endicia, for each account. Use it to check usage against the carriers' limits, and to spot an account that's being throttled or failing.

![API Report: totals and requests per day by account](images/api-report.jpg)

- **Period**: last 7, 30 or 90 days, or your own dates. Days run midnight to midnight, Pacific time.
- **Rate requests**: every rate request sent. **Retries count**, because the carriers count every request they receive. **Token requests** (UPS sign-ins) are counted separately.
- **Average daily volume**: rate requests ÷ every day in the period, including days with no requests. **Per active day** divides only by the days that had requests. Quote runs are weekly, so per active day is closer to what a single run asks of an account in one day. Compare the **Peak day** with the carrier's daily limit.
- **Errors & throttled**: requests the carrier refused or failed. *Throttled* means the carrier asked us to slow down (429 or "busy"), or didn't answer in time.

![By account](images/api-report-accounts.jpg)

The **By account** table has one row per UPS account and one for the Endicia account. Each row shows:
- **Quotes** marks the account each warehouse quotes with. A quoting account is listed even when it made no requests.
- The line under each account splits its requests by what asked for them: quote runs, Products runs, Product quotes or Settings tests.
- **Export CSV** saves the table for the period.

> Note: Usage has been recorded since the API Report was added. Earlier days are **estimated** from the live quote runs and Products runs still stored: one request per saved quote, for the account that quotes for that warehouse today. They don't include retries, token requests, Product quotes or tests. Estimated days are faded in the chart. Nothing is counted in simulated mode, because no carrier is called.

## Checklist after a change

- [ ] **Save & test this account** succeeds for each changed UPS account, and **Test** on each other changed card
- [ ] **Run quotes now** completes, without a *Simulated* badge if you're live
- [ ] The Analysis shows the new run, and the quote-vs-actual difference looks reasonable
