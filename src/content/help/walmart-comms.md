The Walmart MP Comms Manager watches our Walmart Marketplace account and emails the right people when something needs attention: a cancelled order line, an order at risk of being auto-cancelled, a return, an unpublished or out-of-stock listing, a seller performance metric at risk, or a lost Buy Box.

Customer messages are **not** handled here: they keep going through ChannelReply into Zendesk. Walmart has no API for them.

## How it works

Walmart can't call our server (it's on the internal network), so the tool **asks** Walmart's Marketplace API on a schedule:

| What | How often | Notification types |
|---|---|---|
| Orders | every check (15 minutes by default) | Order line cancelled, Order not acknowledged, Order due to ship, New order |
| Returns | every check | Return started, Return delivered, Return completed |
| Items | hourly | Item unpublished, no longer unpublished, out of stock, back in stock |
| Seller performance | daily | Performance at risk, Weekly performance scorecard |
| Buy Box | daily | Buy Box win rate low |

Each event is recorded **once**, so the same cancellation or return is never emailed twice. An event reaches your inbox within one check of it happening on Walmart (up to about 15 minutes for orders, an hour for items, a day for performance and the Buy Box).

**The first check** of each kind only records where things stand, so turning the tool on doesn't email weeks of old returns or every listing that's already unpublished. Two kinds are reported at once even on the first check, because they need action now: **orders not acknowledged** and **orders due to ship**, and **performance metrics already at risk**.

## The notification types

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

## Product ID Sync

The **Product ID Sync** tab writes each Shopify store's IDs to Salsify, so every product record shows where it's listed. It connects to several Shopify stores, each with its own prefix, and stores values like `SpyderProducts.com|8123456789` in one Salsify property (*Shopify Product ID* by default). Each store has its own value next to the others.

Shopify products are matched to Salsify by variant SKU:

| Salsify record | Gets |
|---|---|
| A standalone product (one variant, no Parent ID in Salsify) | the Shopify **product** ID |
| A variant (a product with several variants, or a SKU with a Parent ID) | its Shopify **variant** ID |
| The variant's parent record (Parent ID + suffix, e.g. `IMPC3AM-70P`) | the Shopify **product** ID |

A sync replaces only its own store's value on each record, so another store's value is never touched. It only reads and writes records whose value is new or changed since the last sync. Turn on **Check every record** to read them all again, for example after values were edited in Salsify by hand.

- **Preview** shows what a sync would write, without writing anything. A new store stays in preview until someone switches it to Live.
- **Sync now** writes to Salsify for stores set to Live. Your own Salsify key (My Profile) is used.
- **Records** lists, for the chosen sync, each record written (or that would be), with its values before. It also lists:
  - **Not in Salsify**: a Shopify SKU with no Salsify record;
  - **Conflict**: a SKU on two Shopify products, or one family's variants spread over several Shopify products. These are left for someone to fix in Shopify.

A product deleted from Shopify keeps its value in Salsify: the sync doesn't remove values.

## What's stored

Only what's needed to act on an event: PO and customer order numbers, return order numbers, SKUs, product names, quantities, reasons, dates, prices and performance rates. **Customer names, addresses, phone numbers and emails are never read, stored or emailed**, although Walmart's order data contains them. Events are deleted after 180 days (Settings).
