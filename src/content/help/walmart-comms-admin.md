How to set up the Walmart MP Comms Manager. You need the tool's *manage tool settings* permission.

## 1. Walmart API keys

1. Sign in to **Walmart's Developer Portal** (developer.walmart.com) with your Seller Center account and open its API keys.
2. Create a key for **your own account** (not a solution provider), with **read** access to Orders, Returns, Items, Pricing and Insights. The tool only reads: it never acknowledges, cancels or changes anything on Walmart.
3. In the tool's **Settings → Walmart API**, enter the **Client ID** and **Client Secret** and press **Save & test connection**. A working key shows how many orders came in during the last 7 days.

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

## 6. Product ID Sync

On the **Product ID Sync** tab (settings managers only):

1. **Shopify stores → Add store**: name, shop domain, the **prefix** for its values (e.g. `SpyderProducts.com`; no `|`), and the credentials of a Shopify app with the `read_products` scope. Click **Test**.
2. **Salsify and schedule**:
   - the organization ID;
   - the property for the IDs, which must be **multi-valued** in Salsify (a sync stops with an error otherwise);
   - the Parent ID property and parent suffix (as in the Listing Manager);
   - whose Salsify key scheduled syncs use (that person needs edit rights);
   - the schedule (daily by default, off until turned on).
3. Run a **Preview** and check its records. Then switch the store to **Live** (the Mode switch) and click **Sync now**.

Changing a store's prefix makes the next sync write the new value to every record. The old prefix's values stay in Salsify.

## Troubleshooting

| Error | What to do |
|---|---|
| *Walmart token request failed (401)* | The Client ID or Secret is wrong or was revoked. Create a new key in the Developer Portal and enter it. |
| *(403) … don't have access* | The key lacks a permission (for example Insights or Pricing). Edit the key's permissions in the Developer Portal. |
| *(429)* | Walmart's rate limit. The tool waits and retries; if it keeps happening, check less often. |
| *No recipients* on an event | Add recipients to the type, or default recipients. Events waiting less than a week are then sent at the next check. |
| *No email sender is set up* | Set up the Email sender, or the platform's email. |

Every settings change, test, check now, resend, export and email sent is in the Access log (actions starting *walmart_comms.*).
