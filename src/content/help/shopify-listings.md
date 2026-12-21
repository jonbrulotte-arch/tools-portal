The Shopify Listing Manager keeps our stores' product listings tidy, on a schedule:

- **Group 1: active products on no sales channel.** A product whose status is *Active* but which is on no sales channel can't be seen or bought anywhere. The tool adds it to the store's chosen channels, normally **Online Store**, **Facebook & Instagram**, **Shop** and **Google & YouTube**. This is the same as Shopify's *Include in sales channels*.
- **Group 2: draft products discontinued in Salsify.** A product whose status is *Draft*, and whose **every** SKU is *Discontinued* in Salsify (the *Inventory Status* property), is **deleted** from the store. Just before, the tool sets **Display on Website** to **No** in Salsify for each of its SKUs, so Salsify doesn't publish it again.

- **Active products priced $0.00.** A product whose status is *Active* and which has **any** variant priced **$0.00** could be bought for free. The tool moves it to **Draft**, which takes it off every sales channel. The Log shows it as an error (**Error: $0.00 price**, with the $0.00 SKUs), and an email goes out (see [below](#active-products-priced-000)). It is never added to channels while it's $0.00.

It never touches a product with a SKU on the [exclusion list](#exclusions), and it never touches archived products.

## Preview and Live

Each store is in one of two modes; managers switch between them in Settings:

- **Preview** (every new store starts here): the tool checks the store and records in the **Log** what it *would* change, marked **Preview**. Nothing changes in Shopify.
- **Live**: the tool makes the changes.

Before a store goes live, run a preview and read its planned changes in the Log.

## Overview

**Overview** shows each store:
- its mode;
- the sales channels it adds products to;
- its deletion cap;
- its last run: products checked, added to channels, deleted, held, excluded and failed.

With the *run now* permission you can start a run yourself:
- **Preview now** works on any store and changes nothing.
- **Run live now** is offered only for a store in Live.

While a run is going, the store card and Recent runs show what it's doing and how far it has got, for example *Checking Salsify: 120 of 640 draft products*. A large store takes a few minutes; the Salsify step is the slowest. Press **Stop** to end a run early: it stops within a few seconds, and changes made before then stay in the Log. A run that makes no progress for 30 minutes is marked failed, so it doesn't block the next one.

**Recent runs** lists the 25 newest runs. **Changes** opens a run's entries in the Log.

### The deletion cap and held products

A store deletes at most its cap (25 by default) per run. Any more are **held**: they appear in the Log as *Held (cap)* and are not deleted.

To delete them, press **Delete N held** on the run in Recent runs. You can review them first. Each held product is checked again just before it's deleted: it must still be a draft, every SKU must still be discontinued, and it must not be excluded. A product that no longer qualifies is left alone.

A sudden large number of held products usually means something changed in Salsify. Check before releasing them.

When a **live** run holds products, an email goes to the addresses under Settings → Notifications (ecommerce@jsproducts.com by default). It names the store, says how many were deleted and held, lists up to 20 of the held products, and links to that run's held products in the Log. Previews never send it. If the email can't be sent, the run still finishes and the reason appears in its notes.

## Active products priced $0.00

At each run, any **Active** product with a variant priced **$0.00** is moved to **Draft** (in a preview, the Log only says it *would* be). Only the status changes: the price, the variants and everything else stay as they are. To put it back on sale, set the correct price in Shopify (or in the system that feeds it) and make the product Active again. A draft at $0.00 is left alone, so it's only reported once.

After a **live** run that moved products to Draft, an email goes to the same addresses as the held-products email (Settings → Notifications). It names the store, lists each product with a link to it in Shopify admin and its $0.00 SKUs, each linked to its record in Salsify (when the Salsify organization ID is set in Settings), and links to the run's entries in the Log. It can be turned off in Settings. If Shopify refuses the change, the product is logged as *Failed* with the reason, the run's notes say it may still be on sale, and the next run tries again.

## When is a product deleted?

All of these must be true:
1. Its Shopify status is **Draft**.
2. It has at least one variant, and **every** variant has a SKU.
3. **Every** SKU is in Salsify with the *Discontinued* value. If one size of a product is still active, the product stays.
4. None of its SKUs is excluded.

Then, before the product is deleted, **Display on Website** is set to **No** in Salsify for every one of its SKUs.

For a product with variants, Salsify also has a **parent record** for the family: the SKUs' *Parent ID* with a **P** added (variants with Parent ID IMPC3AM-70 → IMPC3AM-70P). It's set to **No** too, but only if **every** variant in the family is discontinued in Salsify, including variants that aren't on this listing. Otherwise it's left on, and the Log says which variant is still active. A family with no parent record is noted in the Log, and the product is deleted as usual.

If any SKU or parent record can't be updated (for example the Salsify key can't edit products), the product is **not** deleted: it's logged as *Failed* with the reason, and the next run tries again.

A SKU that isn't in Salsify, or has no Inventory Status, keeps its product. If Salsify can't be read at all, the run adds products to channels as usual but deletes nothing, and says why on the Overview.

Before deleting, the tool saves a copy of the product in the Log: title, handle, vendor, type, tags, every variant (SKU, price, barcode) and image links, plus each SKU's *Display on Website* value before the tool changed it. Deleting can't be undone in Shopify, but the copy is enough to recreate the product and put Salsify back.

## Log

**Log** lists every change the tool made, planned or skipped, newest first:

| Status | Meaning |
|---|---|
| Done | Changed in Shopify. |
| Preview | Would be changed; the store was in preview, or someone ran a preview. |
| Held (cap) | Over the store's deletion cap; waiting for someone to delete it from the Overview. |
| Excluded | Would have been changed, but a SKU is on the exclusion list. |
| Error: $0.00 price | An active product had a variant priced $0.00, so it was moved to Draft. Set the price, then make it Active again. |
| Failed | Shopify refused the change, or a held product no longer qualified. The reason is shown. |

Filter by store, action, status and dates, or search by SKU or product name. Click a deleted product to see the copy saved before it was deleted.

**Export to Excel** saves the filtered log, with a *Deleted products* sheet that lists each saved copy one variant per row.

Every change is also recorded in the platform's access log.

## Exclusions

**Exclusions** lists SKUs the tool must never touch, on any store. If **any** of a product's SKUs is on the list, the whole product is left alone.

With the *manage exclusions* permission you can:
- paste SKUs, one per line or separated by commas, with an optional note;
- **Import CSV**, which reads the first column;
- tick SKUs and **Remove** them.

Matching ignores upper and lower case. **Export CSV** saves the list.

## Product ID Sync

The **Product ID Sync** tab writes each store's Shopify IDs to Salsify, so every product record shows where it's listed. It uses the Listing Manager's stores. Each store with an **ID prefix** writes values like `SpyderProducts.com|8123456789` to one Salsify property (*Shopify Product ID* by default), next to the other stores' values.

Shopify products are matched to Salsify by variant SKU:

| Salsify record | Gets |
|---|---|
| A standalone product (one variant, no Parent ID in Salsify) | the Shopify **product** ID |
| A variant (a product with several variants, or a SKU with a Parent ID) | its Shopify **variant** ID |
| The variant's parent record (Parent ID + suffix, e.g. `IMPC3AM-70P`) | the Shopify **product** ID |

A sync replaces only its own store's value on each record, so another store's value is never touched. It only reads and writes records whose value is new or changed since the last sync. Turn on **Check every record** to read them all again, for example after values were edited in Salsify by hand.

Product ID Sync has its own on/off switch and its own Preview / Live for each store, separate from the store's listing runs. A store whose listing runs are off can still sync IDs.

- **Preview** shows what a sync would write, without writing anything.
- **Sync now** writes to Salsify for stores whose sync is set to Live. Your own Salsify key (My Profile) is used.
- **Records** lists, for the chosen sync, each record written (or that would be), with its values before. It also lists:
  - **Not in Salsify**: a Shopify SKU with no Salsify record;
  - **Conflict**: a SKU on two Shopify products, or one family's variants spread over several Shopify products. These are left for someone to fix in Shopify.

A product deleted from Shopify keeps its value in Salsify: the sync doesn't remove values.
