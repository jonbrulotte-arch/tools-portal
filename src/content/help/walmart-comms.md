The Walmart MP Comms Manager watches our Walmart Marketplace account and emails the right people when something needs attention: a cancelled order line, an order at risk of being auto-cancelled, a return, an unpublished or out-of-stock listing, a seller performance metric at risk, or a lost Buy Box.

Customer messages are **not** handled here: they keep going through ChannelReply into Zendesk. Walmart has no API for them.

## How it works

Walmart can't call our server (it's on the internal network), so the tool **asks** Walmart's Marketplace API on a schedule:

| What | How often | Notification types |
|---|---|---|
| Orders | every check (15 minutes by default) | Cancellation requested, Order line cancelled, Order not acknowledged, Order due to ship, New order |
| Returns | every check | Return started, Return delivered, Return completed |
| Items | hourly | Item unpublished, no longer unpublished, out of stock, back in stock |
| Seller performance | daily | Performance at risk, Weekly performance scorecard |
| Buy Box | daily | Buy Box win rate low |

Each event is recorded **once**, so the same cancellation or return is never emailed twice. An event reaches your inbox within one check of it happening on Walmart (up to about 15 minutes for orders, an hour for items, a day for performance and the Buy Box).

**The first check** of each kind only records where things stand, so turning the tool on doesn't email weeks of old returns or every listing that's already unpublished. Two kinds are reported at once even on the first check, because they need action now: **orders not acknowledged** and **orders due to ship**, and **performance metrics already at risk**.

## The notification types

- **Cancellation requested**: a customer asked to cancel an order line that hasn't shipped. Walmart flags the line (*intentToCancel*) but leaves it open, so cancel it in Seller Center with the reason *Customer requested* before it ships. Every open order is checked, so the request is seen at the next check. Sent once per line.
- **Order line cancelled**: an order line was cancelled, with Walmart's cancellation reason. Walmart doesn't say who cancelled (us, the customer or Walmart), only the reason.
- **Order not acknowledged**: an order still isn't acknowledged a set number of hours after it was placed (12 by default). Walmart auto-cancels orders that aren't handled in time, and auto-cancellations hurt our metrics.
- **Order due to ship**: an acknowledged order must ship today, or is past its ship-by date, and hasn't shipped. Sent once a day per order until it ships.
- **New order**: every new order (off by default).
- **Return started / delivered / completed**: a return reached that stage, with the reason the customer gave.
- **Item unpublished**: a listing was unpublished, with Walmart's reasons (for example *Reasonable price not satisfied*). **No longer unpublished** follows when it's back.
- **Item out of stock / back in stock**: a published listing went out of stock on Walmart, or came back.
- **Performance at risk**: one of Walmart's seller performance metrics got worse: Good → Monitor → Urgent. The metrics are on-time delivery, late shipment, cancellations, valid tracking, item not received, negative feedback and returns.
- **Weekly performance scorecard**: every metric's rate and risk level, once a week (Monday by default).
- **Buy Box win rate low**: a SKU's Buy Box win rate fell below a set percentage (50% by default), with our price, the Buy Box price and Walmart's suggested price.

**Not covered:** Walmart's *intent to cancel* notice (a customer asking to cancel before we ship) is only sent to webhooks, which this server can't receive. Cancellations still show up once they happen.

## How each type is emailed

In Settings, each type is set to one of:
- **At once**: emailed after the check that finds it. Everything from one check goes in one email per recipient list.
- **Daily summary**: collected into one email a day (7 AM by default).
- **Off**: recorded on the Events tab only.

Each type can have its own recipients; a type without its own uses the default recipients.

## Overview

**Overview** shows:
- each part the tool checks (orders, returns, items, performance, Buy Box, and sending emails), when it last succeeded, and its error if it's failing;
- each notification type: how it's emailed, how many were found in the last 7 days, and the latest one.

With the *check now & resend* permission, **Check now** reads Walmart straight away (every part with a type turned on) and emails what's due.

## Events

**Events** lists everything the tool found, newest first. Filter by type, by email status (emailed, waiting, failed, not emailed) and by date, or search for a PO, customer order, return or SKU. Click an event for its details and who it was emailed to. **Email now / Email again** sends it to its type's current recipients. **Export CSV** downloads the list with the same filters.

An email that couldn't be sent shows **Email failed** with the reason; it's tried again at every check for a week.

## Item ID Sync

**Item ID Sync** copies each Walmart item into Salsify, matched by SKU (the Walmart SKU is the Salsify product ID):

| Salsify property | From Walmart's Item report |
|---|---|
| WM.com MP Item ID | Item ID |
| WM.com MP Item Name | Product Name |
| WM.com MP Status | Lifecycle Status - Publish Status, e.g. *ACTIVE - PUBLISHED* |
| WM.com MP Category | Lagtime Category |

- **Run now** asks Walmart for the Item report. Walmart takes **15 to 45 minutes** to produce it; the run shows *Waiting for Walmart's Item report* and carries on by itself, so you can leave the page. A report Walmart made in the last 6 hours is used straight away.
- **Upload report…** runs from an Item report you downloaded from Seller Center (the .csv, or the .zip holding it) without waiting. The file is read and not kept.
- In **Preview** (the badge next to the title), nothing is written: the run lists what it would change. In **Live**, the changed values are written.
- Only values that differ from Salsify's are written. A blank value in the report (for example no Lagtime Category) leaves the Salsify value as it is.
- An item whose values are the same as when they were last confirmed in Salsify isn't read again. Turn on **Check every product** to re-read them all.
- Click a run to see each product's changes (before → after), and items that **aren't in Salsify**.
- **Stop** ends a run; values written before then stay written.

## SKU Clean Up

**SKU Clean Up** finds Walmart listings that are still in the assortment (Lifecycle Status **ACTIVE**, published or not) whose Salsify **Inventory Status** is **Discontinued**, and **retires** them on Walmart.

- Walmart's API has no "unpublish": **retiring** is how a listing is removed. It takes Walmart **up to 48 hours**, and it can't be undone from the tool (the listing would have to be set up again).
- **Scan now** uses Walmart's Item report, like Item ID Sync (a recent one is reused, otherwise Walmart takes 15 to 45 minutes). **Upload report…** scans a Seller Center Item report straight away.
- In **Review** mode (the badge next to the title), a scan only lists the discontinued SKUs. With the manage-settings permission, tick the ones to retire and click **Retire selected**, or **Retire all**, then confirm.
- In **Live** mode, a scan (also a scheduled one) retires what it finds itself, unless it finds more than the **Live limit** (50 by default). Then it retires none and says so, and someone reviews the list and retires from it.
- Each SKU is checked in Salsify again just before it's retired. One that's no longer Discontinued is **Skipped**.
- A listing that isn't in Salsify is listed as **Not in Salsify** and never retired. A SKU retired in the last 7 days shows as **Retirement pending** (Walmart can still list it as active for up to 48 hours).
- **Export CSV** downloads every SKU in the run (following the **Show** filter), even when the page shows only the first 1,000. The tick box in the header selects the rows shown; **Retire all** covers every SKU to retire. Every SKU retired is in the Access log (*walmart_comms.sku_cleanup.retired*), with who retired it and Walmart's reply.

## What's stored

Only what's needed to act on an event: PO and customer order numbers, return order numbers, SKUs, product names, quantities, reasons, dates, prices and performance rates. **Customer names, addresses, phone numbers and emails are never read, stored or emailed**, although Walmart's order data contains them. Events are deleted after 180 days (Settings).
