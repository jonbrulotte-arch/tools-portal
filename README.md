# Tools Portal

An internal platform that hosts tools for employees. Admins invite people by email, control which tools each person can open, and every action on the platform is recorded in an access log.

Built on the Sympl design-system starter: Next.js 16 (App Router), React 19, Prisma 7 + PostgreSQL, NextAuth v5, Tailwind v4. Visual rules are in `docs/design-system.md`; conventions for contributors are in `CLAUDE.md`.

## Modules

| Module | Where | Who |
|---|---|---|
| **Dashboard** | `/dashboard` | Everyone. Cards for the tools you can access, with a description and "what it's used for". |
| **Users** | Admin → Users | `admin.users`. Invite by name + email (sent through Microsoft Graph), resend invites, password resets, disable/enable, unlock, delete, change role, per-user tool overrides (Grant / Deny / Inherit). |
| **Roles & Permissions** | Admin → Roles & Permissions | `admin.roles`. Roles bundle admin permissions, tool access and tool-specific permissions. *Super Admin* always has everything. |
| **Tools** | Admin → Tools | `admin.tools`. Rename tools, edit descriptions/usage text and icon, enable/disable. |
| **Access Log** | Admin → Access Log | `admin.audit`. Every sign-in attempt (success, wrong password, unknown email, locked, disabled), sign-out, page view, admin change, backup and tool action, with IP and user agent. Filter, inspect and export to CSV. |
| **Backup & Restore** | Admin → Backup & Restore | `admin.backup`. Full JSON backups (gzipped) of every table, on demand or on a schedule; download, upload and restore. |
| **Settings** | Admin → Settings | `admin.settings`. Branding (site name, accent word, tagline, logo), Microsoft Graph email, sign-in security, backup schedule. |
| **Shopify Discount Code Generator** | `/tools/shopify-discounts` | Users granted the tool. Create discount codes on connected Shopify stores; every attempt is kept in the tool's discount log. |
| **Shipping Rates Generator** | `/tools/shipping-rates` | Users granted the tool. Upload the ship cost history report, quote UPS Ground and USPS Ground Advantage from each warehouse for zones 2–8, find the most-used zone and the weight where UPS becomes cheaper, and check quotes against actual costs. |
| **Packaging Configurator** | `/tools/packaging-configurator` | Users granted the tool. Find the best box or mailer for parts (by part number or scanned UPC) or a typed-in size, with actual, DIM and billed weight and the price on each shipping method; pack a spreadsheet of orders at once; a report of the whole Salsify product list against our packaging. Packaging and shipping methods need *Packaging Configurator: manage packaging & shipping methods*; the Salsify list, fit rules, sync and push need *manage tool settings*. |
| **Automated Emails (EDI)** | `/tools/auto-emails` | Users granted the tool can view emails and the log; Super Admins and roles with *Automated Emails (EDI): manage tool settings* create, edit and send them. Each email runs a read-only SQL query every 15 minutes and emails only records it hasn't sent before. |

Effective tool access = tools of the user's role + user "Grant" overrides − user "Deny" overrides. Disabled tools are hidden from everyone.

## Deploying with `deploy.sh` (recommended)

On the server (Docker with the compose plugin, git):

```bash
git clone https://github.com/jonbrulotte-arch/tools-portal.git && cd tools-portal
```

```bash
./deploy.sh install
```

`install` checks Docker, disk space and port 8016. It then creates `.env`: it generates every secret, asks for the first admin's email, name and password, and sets the file to mode 600. Finally it builds the image, starts PostgreSQL and the app, and waits until the app's health check passes. For automation, pass `--yes --admin-email you@company.com --admin-name "Your Name"`.

| Command | What it does |
|---|---|
| `./deploy.sh update` | Dumps the database, runs `git pull --ff-only`, rebuilds and restarts, then waits for the health check. If the new version doesn't become healthy, it rolls the app back to the previous image automatically and prints the command to restore the pre-update database dump. Options: `--branch main`, `--force`, `--no-pull`. |
| `./deploy.sh rollback [--with-db latest\|FILE]` | Switches back to the previous image and optionally restores a database dump. A safety dump is taken first. |
| `./deploy.sh backup` | Saves a database dump to `.deploy/db-backups/` and copies the in-app backups to `.deploy/app-backups/`. Copy `.deploy/` off the server regularly. |
| `./deploy.sh restore-db FILE\|latest` | Replaces the database with a dump. A safety dump is taken first. |
| `./deploy.sh status` | Shows containers, health, running and previous versions, recent dumps, deploy history and disk space. |
| `./deploy.sh logs [app\|db]`, `start`, `stop`, `restart` | Day-to-day operations. |
| `./deploy.sh env-check` | Validates `.env`: secret strength, a URL-safe DB password and URL format. |

Building needs about 3 GB free. Each successful update clears Docker build cache older than a week, and a build with less than 3 GB free first clears it, then stops before building if that isn't enough. To free more by hand: `docker builder prune -af && docker image prune -f`. Never prune Docker volumes: the database lives in one.

Every run is logged to `.deploy/deploy.log`. The last 10 database dumps are kept (`--keep N` changes this). `./deploy.sh help` lists all options. The app exposes `GET /api/public/health` (database check plus running version), which Docker's healthcheck and the script use.

## Deploying manually (Docker, http://10.0.10.106:8016)

On the server (Docker with the compose plugin):

```bash
git clone <this repo> tools-portal && cd tools-portal
cp .env.example .env
```

Edit `.env`: set `AUTH_SECRET`, `APP_ENCRYPTION_KEY`, `POSTGRES_PASSWORD` and the `SEED_ADMIN_*` values. Generate each secret with `openssl rand -base64 32`. Then:

```bash
docker compose up -d --build
```

On every start the app container applies database migrations, makes sure the default roles, tools and first admin exist, and then serves on port **8016**. Sign in at `http://10.0.10.106:8016` with the seed admin and change the password under **My Profile**.

- `.env` is git-ignored and only read by Docker (`env_file`); nothing secret is baked into the image.
- PostgreSQL is not published to the host. Data lives in the `db-data` volume, backups in the `backups` volume (`/app/backups`).
- Keep a copy of `APP_ENCRYPTION_KEY` somewhere safe. Stored API secrets are encrypted with it, and restoring a backup on a new server needs the same key.
- The site runs over plain HTTP on the internal network. If you later put it behind HTTPS, update `AUTH_URL` and `APP_URL`.

Update to a new version with `git pull && docker compose up -d --build`.

### Several platforms on one server

Browsers keep cookies per host name, not per port, so every site on `10.0.10.106` shares one cookie jar. When two platforms use the same sign-in cookie name (NextAuth's default is `authjs.session-token`), signing in to one signs you out of the other. The portal names its cookies `tools-portal.*`, so other platforms on other ports don't sign people out of it. To run a second copy of the portal on the same server, give it its own name with `AUTH_COOKIE_PREFIX` in `.env`.

- **Other platforms:** they need the same fix, each with its own cookie name. Otherwise they can still sign each other out.
- **Without code changes:** give each platform its own host name pointing at the same IP, set up in DNS or the hosts file, e.g. `tools.yourcompany.local:8016` and `pm.yourcompany.local:8020`. Cookies are then kept apart by host. Set `AUTH_URL` and `APP_URL` to the new address.

After the update that introduced these names, everyone signs in once more.

## Email invitations (Microsoft Graph)

1. In Microsoft Entra ID → App registrations → **New registration** (single tenant).
2. **API permissions** → Add → Microsoft Graph → **Application permissions** → `Mail.Send` → **Grant admin consent**.
3. **Certificates & secrets** → New client secret; copy the *value*.
4. In the portal: Admin → Settings → Email. Enter the tenant ID, client ID, secret and the mailbox to send from (a licensed or shared mailbox), save, then **Send test email**.

Optional: limit the app to that one mailbox with an Exchange Online application access policy. If email isn't configured, inviting a user still works and the admin is shown the invite link to share manually.

## Connecting Shopify stores

In the tool, open **Stores** → **Add store**. Only admins can add, edit, test or remove stores: Super Admins, and users whose role has at least one admin permission (Users, Roles, Tools, Access Log, Backup or Settings). Other users with access to the tool can create discounts on the connected stores but never see the Stores tab. Two ways to authenticate:

- **Client ID & secret (Dev Dashboard app, recommended).** Create an app in the Shopify Dev Dashboard with Admin API scopes `write_discounts, read_discounts, read_products`, release a version and install it on the store (the store must be in your organization). Paste the Client ID and secret. The portal exchanges them for an access token with the client-credentials grant and refreshes it every 24 hours.
- **Admin API access token.** For an existing custom app created in Shopify admin: paste its `shpat_…` token (same scopes).

Use **Test connection** to confirm the store name, currency and scopes.

**Form settings.** Shown to Super Admins and to roles with *Shopify Discount Code Generator: manage tool settings* (Admin → Roles & Permissions). The tool's **Form settings** tab sets what the New discount form starts with for *Requirements & limits* (minimum purchase, total usage limit, one use per customer) and *Combinations*, for all stores. Each group can be **locked for regular users**: they see it greyed out with "Set by your admin", and the server rejects a submission that changes a locked value (logged as `shopify.discount_blocked_by_lock`). Admins and settings managers can still change locked values on each discount. Credentials are encrypted at rest and never sent back to the browser.

Creating a discount: **New discount** → pick the store(s) → title and code (single code or N generated unique codes) → percentage, fixed amount or free shipping → applies to all products, specific collections or specific products (single store) → minimum purchase, usage limits, combinations, start/end dates → **Create discount**. The tool calls `discountCodeBasicCreate` / `discountCodeFreeShippingCreate` (plus `discountRedeemCodeBulkAdd` for extra codes) and records the request, response and result in the discount log. Users see their own discounts unless they have *Shopify: view all discounts*.

## Shipping Rates Generator

Tabs: **Analysis**, **Cost reports**, **Quotes** and **Settings**. Settings is shown to Super Admins and roles with *Shipping Rates Generator: manage tool settings*.

**Cost reports.** Upload the Ship Cost History export (`.xlsx`, up to 80 MB) and it is processed in the background (about 15 s for 70,000 rows).
- UPS invoice lines are added up per tracking number: freight, fuel, residential, delivery area and so on.
- The warehouse comes from the UPS shipper account in the tracking number (Settings → UPS accounts) or from the USPS origin ZIP.
- Only our own **prepaid** shipping is analysed. Third-party and collect packages are left out, though they still help learn which UPS zone each city is in.
- USPS rows have no zone. The zone is taken from our UPS shipments to the same city where there are any; otherwise it is estimated from the distance, using zone boundaries learned per warehouse from the UPS invoices.
- Only totals per carrier, service, warehouse, zone and weight are stored. No names or addresses are kept.

**Products** (tab between Product quote and Cost reports) quotes every product on a Salsify list and keeps the results to browse.
- Each product is read from Salsify (shipping weight and box, with the UPC fallback) and quoted one at a time. That's 42 live quotes: 2 warehouses × zones 2–8 × USPS Ground Advantage, UPS Ground commercial and UPS Ground residential. A 1,000-product list is about 42,000 quotes, so long lists take hours.
- The tab shows each product's billable weights and, for each warehouse's most-used zone, the cheapest price for a home and for a business address. Search, filter (quoted / missing weight or size / failed), click a product for every zone, or export the run to CSV.
- **Settings → Products (Salsify list):**
  - the list ID (from the list's Salsify address);
  - whose saved Salsify key scheduled runs use (**Run now** uses your own key if you have one);
  - the schedule: weekly, default Sunday 1:00 AM Pacific, live mode only;
  - how many runs to keep;
  - **Save & test list**, which reads the first products.
- Lists are read with Salsify's list filter (`=list:<id>`). If Salsify rejects it, the test says so.
- Runs can be cancelled between products. Starts, finishes, skips and clean-ups are in the Access Log as `shipping.product_*`.

**Mango import.** Instead of downloading and uploading, **Import from Mango** on the Cost reports tab pulls a date range straight from Mango's Ship Cost History export (`…/exshipcost?from=&to=&limitedFields=false`, a plain GET on the internal network, no login).
- Settings → **Mango cost import** sets the export URL and an automatic import: by default weekly on Monday at 12:00 AM Pacific, an hour before the scheduled quote run, covering the last 90 days. Older automatic imports beyond the number to keep are deleted; uploads and button imports are kept.
- **Save & test Mango** downloads the last two days and checks that every required column is there, without saving anything.
- The portal's Docker container must resolve `mango.jsproducts.com`. Docker uses the host's DNS, so this normally works; if the test says it couldn't connect (`ENOTFOUND`), add `extra_hosts: ["mango.jsproducts.com:<Mango's IP>"]` under the app service in `docker-compose.yml` and run `./deploy.sh update`.
- Imports, tests, failures and clean-ups are in the Access Log as `shipping.mango_*`.

**Quotes.** A run requests one rate per warehouse, zone (2–8) and weight. That means USPS Ground Advantage at 4/8/12/15.99 oz and 1–20 lb, plus UPS Ground commercial and residential at 1–150 lb (4,536 quotes with the defaults).
- Each zone is quoted to one destination ZIP: the one set in Settings, else the city we ship to most in that zone according to the latest report, else a ZIP mid-way through the zone by distance.
- Runs can be cancelled and exported to CSV.
- **Scheduled run** (Settings → Scheduled quote run): runs the full grid automatically, weekly on the chosen day (default Monday 1:00 AM Pacific, after UPS's weekly fuel-surcharge update) or daily, in the chosen time zone (the server clock is UTC). Live mode only; skipped if a run is already going. Failed quotes are re-quoted once at the end, and only the newest N scheduled runs are kept (runs started by hand are never deleted). Starts, skips and clean-ups are in the Access Log as `shipping.scheduled_run*`.

**Modes.** In **simulated** mode (the default) prices are placeholders, so the cutoff and accuracy figures are only a demonstration. A banner says so everywhere. Switch to **live** once credentials are set:
- **UPS:** each UPS account quotes with its **own** API credentials. For every account ticked under *Quote with*, create an app at developer.ups.com with the *Rating* product, linked to that account number. Then enter its Client ID and secret with **Set credentials** on the account's row in *UPS accounts → warehouse*. Both are encrypted, write-only, and shown only as the client ID's last 4 characters. An account without credentials fails with a clear error; there is no shared fallback. Environment and API version are shared, on the *UPS API* card. Negotiated rates are used when the account has them. On upgrade, the old shared Client ID and secret are moved to the first warehouse's quoting account. Set `UPS_API_BASE` to point quotes at a stand-in server (tests only).
- **USPS (Endicia):** enter the Requester ID, Account ID and pass phrase, and the production `EwsLabelService.asmx` endpoint (the default is Endicia's test server).
- **Save & test** sends one real 2 lb zone-5 quote. Secrets are encrypted at rest and never sent back to the browser.

**Analysis** shows:
- shipments per zone for each warehouse;
- per warehouse and zone, the lightest weight from which UPS stays cheaper than USPS, both from the quotes and from our actual costs;
- a rate-by-weight chart with a table under it (USPS, UPS commercial and UPS residential prices per weight and which is cheaper), exportable to CSV for the current warehouse and zone or for all of them;
- quote-vs-actual accuracy per carrier, warehouse and zone.

**Product quote** quotes one part at its real weight and box size.
- Enter a part number and **Look up in Salsify**. The part's shipping weight and length × width × height are read from Salsify, and you can adjust them or type them by hand.
- **Get quotes** asks UPS Ground (commercial and residential) and USPS Ground Advantage for a price from each chosen warehouse to every zone, using the same destination ZIPs as the rate chart. The package size is sent, so the carriers apply dimensional weight.
- Each price is shown next to the rate chart (a quote run) at the part's billable weight, with the difference and the cheaper carrier for business and home addresses. Results can be exported to CSV.
- Billable weight: UPS L×W×H ÷ 139; USPS L×W×H ÷ 166 only for parcels over 1 cubic foot.

**Salsify setup.**
- In the tool's **Settings → Salsify**, set the organization ID (from the Salsify address bar, `app.salsify.com/app/orgs/s-…/`). Also set the field names to read; the defaults are *Shipping Weight (Pounds)*, *Shipping Length/Width/Height (Inches)*, *Item Name* and *Shipping Packaging Type*. The part number is the Salsify product ID.
- **Fallback fields** (default *UPC Weight (Pounds)* and *UPC Length/Width/Height (Inches)*) are used when a part doesn't have all four shipping values. They're used as a set, so weight and size describe the same package; if the fallback set is incomplete too, only the gaps are filled. Product quote flags parts that used fallback values.
- Each user adds their **own Salsify API key** in **My Profile → Salsify API key**. The key is encrypted per user (`UserCredential` table), never sent back to the browser, and used only for that user's lookups. Saving, testing, removing and every lookup are recorded in the Access Log.

**Blended shipping cost** (Products tab, Product quote): one expected cost per unit across both warehouses, for ROIs. It's Σ warehouse share × that warehouse's zone mix (latest cost report) × the cheaper carrier per cell, weighted by residential share.
- **Warehouse share**: the product's own shipments last month (5 or more, UPS and USPS; each tracking number is placed by the cost reports' `ShipmentOrigin` record or the UPS account), else where it's stocked (one warehouse, or the one with most stock), else the company-wide split. Full formulas: the *methodology & calculations* help page.
- **Where stock and shipments come from**: Mango's inventory page, read nightly (Settings → Mango inventory; `src/lib/shipping/mango-inventory*.ts`). The page is parsed, and a layout change is recorded as an error, never as zero stock.
- **Simple version**: single-warehouse products use that warehouse's usual zone mix and may be understated.
- **Reality check**: a card on the Products tab compares the method with what was actually paid, by weight band.
- **Blended costs CSV**: one row per product.

**Push to Salsify** (`src/lib/shipping/salsify-push.ts`): on a schedule (weekly, Monday 6 AM by default) or **Push now**, each product's blended cost is written to the Salsify property set in Settings, as three text values `[cost, note, date]`. Only changed cost/note values are written (`SalsifyPush` remembers the last value). Simulated prices are never pushed. It uses the Products runs' Salsify key, which needs edit rights.

**API Report** (managers): carrier API usage per account (each UPS account and the Endicia account):
- what's counted: rate requests (every attempt, retries included), token requests, errors and throttling;
- **average daily volume**, both over calendar days and per active day, plus the peak day;
- a daily chart, a by-source split and a CSV export.

Every live carrier call is counted in `src/lib/shipping/carriers.ts` (`recordApiCall`). Counts are buffered and written as per-day (Pacific) counters in `CarrierApiUsage`. On first start, earlier days are estimated from the live quote and Products runs still stored, and labelled *estimated*.

ZIP and city coordinates come from [GeoNames](https://www.geonames.org/) (CC BY 4.0), bundled in `src/lib/shipping/us-geo.json`.

## Packaging Configurator

Tabs: **Configurator**, **Bulk**, **Products**, **Packaging**, **Shipping methods**, **Report** and **Settings**. Ported from the stand-alone Packaging Configurator (the fit, DIM and billed-weight rules are unchanged; packaging over its weight limit now ranks last). Products come from the tool's own Salsify list and fields (a sync, scheduled or on demand, with the person's own Salsify key or the one chosen in Settings); packaging, shipping methods and rate cards are kept in the portal (tables `Pack*`). The analysis runs after each sync and a few seconds after packaging, methods or fit rules change; the push writes each product's calculated shipping size and billed weight to four Salsify properties, only when they changed. Code: `src/lib/packaging/` (`engine.ts` and `report.ts` are pure and tested). Guides: *Packaging Configurator: guide / methodology & calculations / settings* in Help & Docs.

## Automated Emails (EDI)

Tabs: **Emails**, **Email log** and **Settings**. Creating and editing emails, running queries, sending and changing settings need *Automated Emails (EDI): manage tool settings* (or Super Admin). Anyone with the tool can view the emails and the log.

**Settings** (secrets encrypted, never shown again):
- **Microsoft Graph:** an Entra ID app registration with the `Mail.Send` application permission (admin consented), its tenant ID, client ID and secret, and the mailbox to send from. This is separate from the portal's invitation email. **Save & send a test** emails you.
- **SQL Server:** server, port (default 1433; for a named instance enter `host\INSTANCE` and the port is found through SQL Browser on UDP 1434), database, and either a **SQL Server login** or a **Windows (domain) account** (domain + account + password, signed in with NTLM like SSMS "Windows Authentication"; typing `DOMAIN\account` fills in the domain). Use a login with read-only rights (e.g. only `db_datareader`). The portal server (Docker container) must reach SQL Server on its port (1433 by default). **Save & test connection** shows the server version and database.
- **Schedule & limits:**
  - automatic sending on or off for every email;
  - how often to check (5/15/30/60 minutes; default 15);
  - most records in one email (the rest go in the next run);
  - date format and time zone for the subject date;
  - how long to remember sent records (default 120 days, which must be longer than any query's look-back) and to keep the log (default 180 days).

**An automated email** has these parts:
- **Contacts:** To and CC.
- **Subject:** optionally followed by " - <send date>".
- **Intro text.**
- **SQL query:** a single read-only `SELECT` or `WITH … SELECT`. The tool refuses anything that writes or executes, runs the query in a transaction that's always rolled back, and stops after 60 seconds or 20,000 rows. **Test query** shows the columns, the first 50 rows and how many are new.
- **Key columns:** the column(s) that identify a record, e.g. PO number + line.
- **Closing text.**
- **Preview** shows the email as it would be sent, and **Save & send test to me** sends it to you only (`[TEST]` in the subject) without marking anything as sent.

**How sending works:** every check runs the query and drops rows whose key was already emailed. If anything is new, it sends one email with those rows, then records their keys. Keys are recorded only after Microsoft accepts the email, so a failed send is retried on the next check. A row is sent once per key; later changes to it aren't re-sent. **Forget sent records** (in the editor) clears an email's history so it sends everything again.

**Email log:** every send and failure (checks that found nothing new aren't logged), with the recipients, the records, the exact email body and the error with Microsoft's request ID. You can filter it and export it to CSV. Everything is also in the Access Log as `auto_email.*`.

## Help & Docs

**Help & Docs** (sidebar → Support) holds the guides and SOPs, and each tool's header has a **Help** link to its guide. Each person sees only the guides for what they can access:
- **Getting started**: everyone.
- **A tool's user guide**: anyone with that tool.
- **A tool's manager guide**: people with the tool's *manage tool settings* permission. One example is the **EDI Admin SOP** for Automated Emails (EDI).
- **Admin guides**: people with the matching admin permission.

Super Admins see every guide. A disabled tool's guides are hidden. Opening a guide you can't see returns "not found" and is recorded in the Access Log.

The guides are Markdown in `src/content/help/<slug>.md`, registered (with their audience) in `src/lib/help/registry.ts`. Their screenshots are in `src/content/help/images/<slug>/`. Images are served only through `/api/help/image/…` to people who may read the guide, never from `public/`. The screenshots use sample data from a separate demo database; see `scripts/docs/README.md` for how to retake them after a UI change.

## Backups

- **Create backup now** writes `backup-YYYYMMDD-HHMMSS-manual.json.gz` to the backups volume. Scheduled backups (Settings → Backup schedule, daily at 02:00 by default, keeping 14) are pruned automatically; manual ones are never pruned.
- **Restore** replaces *all* data, including the access log, with the backup's contents in one transaction. Before restoring, the portal takes a `pre-restore` safety backup. Everyone is signed out afterwards.
- Download backups regularly and keep them off the server.

## Local development

Requires Node 22 and PostgreSQL.

```bash
npm install
cp .env.example .env
```

In `.env`, set `DATABASE_URL`, `AUTH_SECRET`, `APP_ENCRYPTION_KEY`, `AUTH_URL=http://localhost:8016`, `APP_URL=http://localhost:8016` and the `SEED_ADMIN_*` values. Then:

```bash
npx prisma migrate dev
```

```bash
npm run db:seed
```

```bash
npm run dev
```

Checks: `npm run lint`, `npm run typecheck`, `npm test`. Database integration tests (backup round-trip, Shopify create flow against a mocked API) run when `TEST_DATABASE_URL` points to a disposable database with migrations applied.

## Adding a new tool

1. Add an entry to `src/lib/tools/registry.ts` (slug, name, description, usage text, icon from `src/components/tool-icon.tsx`). It's synced into the database on startup.
2. Build pages under `src/app/(app)/tools/<slug>/`, guarded with `requireTool("<slug>")`.
3. Put APIs under `src/app/api/tools/<slug>/`, guarded with `guard({ tool: "<slug>" })`, and record actions with `logAudit(...)`.
4. Every tool automatically gets a *"<tool>: manage tool settings"* permission (`toolSettingsPermission(slug)` in `src/lib/permissions.ts`); guard the tool's settings pages and APIs with it, and describe what it covers in the registry's `settingsDescription`. Extra capabilities go in `EXTRA_TOOL_PERMISSIONS`; both appear in the role editor automatically.
5. Add any new Prisma models to `TABLE_ORDER` in `src/lib/backup.ts` (backups fail loudly if one is missing).
6. Add its guides to `src/lib/help/registry.ts` and `src/content/help/` (a user guide for `{ tool }`, and a manager guide for `{ toolManager }` if it has settings), and put `<ToolHelpLink>` in its layout header.
