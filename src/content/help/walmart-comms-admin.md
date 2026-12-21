How to set up the Walmart MP Comms Manager. You need the tool's *manage tool settings* permission.

## 1. Walmart API keys

1. Sign in to **Walmart's Developer Portal** (developer.walmart.com) with your Seller Center account and open its API keys.
2. Create a key for **your own account** (not a solution provider), with **read** access to Orders, Returns, Items, Pricing and Insights. The tool only reads: it never acknowledges, cancels or changes anything on Walmart.
3. In the tool's **Settings → Walmart API**, enter the **Client ID** and **Client Secret** and press **Save & test connection**. A working key shows how many orders came in during the last 7 days.

**Look up an order** (under the keys) reads one order from Walmart, by purchase order or customer order number, and shows it exactly as the API returns it: each line's status, quantity, cancellation reason and date, then the full record with a **Copy** button. It's read-only. Customer names, addresses, phone numbers and emails are removed before it reaches the page. Use it to see what Walmart has filled in, for example after a customer asks to cancel. Walmart documents a customer's cancellation *request* only as a push notification, not in the orders the tool reads. So *Order line cancelled* is sent once the line is cancelled in Seller Center, not when the customer asks.

The keys are encrypted, never shown again and never sent to the browser. Type new ones to replace them.

## 2. Email sender

Notifications are sent through Microsoft Graph:
- **Leave the Email sender empty** to send from the platform's email (Admin → Settings → Email).
- Or give the tool its own sender, for example a *walmart@* shared mailbox: an Entra ID app registration with the **Mail.Send** application permission (admin consented), its tenant ID, client ID and secret, and the mailbox to send from.

**Save & send a test** sends a short email to you. **Use the platform's email instead** forgets the tool's own sender.

## 3. Notification types and recipients

1. Enter the **Default recipients**: used by every type without its own.
2. For each type, choose **At once**, **Daily summary** or **Off**, and optionally its own recipients (up to 10, separated by commas).
3. Set the two thresholds:
   - **Order not acknowledged**: after how many hours (12 by default). Walmart auto-cancels unhandled orders, so keep this well inside its window.
   - **Buy Box win rate low**: below what percentage (50 by default).
4. Press the **send** icon on a row to email a sample of that type to its recipients. Samples use made-up order numbers and SKUs and are marked *[Test]*.

A type that's turned on needs recipients (its own or the default ones) before **Check Walmart automatically** can be turned on. Until then you can save the API keys and use the Test buttons with no recipients set.

## 4. Schedule

- **Check Walmart automatically**: off until you turn it on. Turn it on once the keys work.
- **Check orders and returns every** 5, 15 (default), 30 or 60 minutes. Items are checked hourly.
- **Read performance and Buy Box at**: the hour of the daily check (6 AM by default).
- **Send the daily summary at**: 7 AM by default.
- **Weekly scorecard on**: Monday by default; it's sent with that day's performance check.
- **Time zone** for all of these, and how long events are kept (180 days).

## 5. Failure alerts

Turn on **Email when a check fails** and enter who should hear about it (for example IT or the e-commerce manager). After a scheduled check, they get:
- an email when a check (orders, returns, items, performance, Buy Box, or sending the notifications) **starts failing** or its error changes;
- a **reminder once a day** while it keeps failing;
- a note when it **works again**.

Alerts are sent from the platform's email when it's set up, so they still arrive when the tool's own sender is the problem. **Send test alert** sends an example.

## 6. Item ID Sync

On the **Item ID Sync** tab, the **Settings** card (with the manage-settings permission):
- **Salsify organization ID**, and whose **Salsify key** scheduled runs use (someone who runs it themselves uses their own key from My Profile).
- The four **properties** written (*WM.com MP Item ID*, *Item Name*, *Status*, *Category* by default). Changing one makes the next run check every product.
- **Item report version** asked for from Walmart (v6).
- **Live**: switching it on needs confirming. Run in preview first and check the products listed.
- **Schedule**: off by default; daily or weekly at a set hour. Walmart then takes 15 to 45 minutes to produce the report.

It uses the Walmart API keys above; the key needs access to **Reports** (On-Request Reports). Walmart allows 20 report status checks an hour; a run checks every 5 minutes and gives up after 2 hours. If the server restarts while a run waits for its report, it carries on waiting for the same report.

## 7. SKU Clean Up

On the **SKU Clean Up** tab, the **Settings** card:
- The Salsify **property** and **Discontinued value** (*Inventory Status* = *Discontinued* by default; case is ignored). The Salsify organization and key are Item ID Sync's.
- **Review / Live**: switching to Live needs confirming. Run a few scans in Review first and check their lists.
- **Live limit per scan** (50): a Live scan that finds more retires none, which protects against a mistake in Salsify (for example a bulk edit).
- **Schedule**: off by default; weekly on Mondays at 6 AM once on.

Retiring a SKU (from a list, or switching to Live) needs the manage-settings permission; scanning needs *check now & resend*. The Walmart API key needs access to **Items** (to retire) and **Reports**.

## Troubleshooting

| Error | What to do |
|---|---|
| *Walmart token request failed (401)* | The Client ID or Secret is wrong or was revoked. Create a new key in the Developer Portal and enter it. |
| *(403) … don't have access* | The key lacks a permission (for example Insights or Pricing). Edit the key's permissions in the Developer Portal. |
| *(429)* | Walmart's rate limit. The tool waits and retries; if it keeps happening, check less often. |
| *No recipients* on an event | Add recipients to the type, or default recipients. Events waiting less than a week are then sent at the next check. |
| *No email sender is set up* | Set up the Email sender, or the platform's email. |
| Item ID Sync: *lacks the column …* | Walmart's report doesn't have that column in this version. Try another **Item report version**, or upload a report from Seller Center. |
| Item ID Sync: *wasn't ready after 2 hours* or *couldn't generate* | Walmart is slow or failed. Run again later, or upload a report from Seller Center. |
| Item ID Sync: many *Not in Salsify* | Those Walmart SKUs aren't Salsify product IDs. |
| SKU Clean Up: *more than the Live limit* | Check the run's list. If it's right, retire from the list (or raise the limit); if not, fix Salsify. |
| SKU Clean Up: a SKU *Failed* | Walmart refused to retire it; the reason is shown. Retire it in Seller Center if needed. |

Every settings change, test, check now, resend, export, email sent, Item ID Sync run and SKU retired is in the Access log (actions starting *walmart_comms.*).
