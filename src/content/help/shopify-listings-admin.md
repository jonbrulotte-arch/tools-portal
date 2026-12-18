For managers of the Shopify Listing Manager: people with the tool's **Manage tool settings** permission, and Super Admins. It covers connecting stores, choosing sales channels, switching a store to Live, the schedule and Salsify. How the tool decides what to change is in *Shopify Listing Manager: guide*.

The tool keeps its own stores, credentials and settings. They're separate from the Shopify Discount Code Generator's, so changing one tool never affects the other.

## Connecting a store

1. Create a Shopify app for the store, one of two ways:
   - **Dev Dashboard app** (recommended): in the Shopify Dev Dashboard, create an app with the Admin API scopes `read_products`, `write_products`, `read_publications` and `write_publications`. Release a version and install it on the store, then copy its **Client ID** and **Client secret**.
   - **Admin API access token**: a custom app created in Shopify admin, with the same scopes. Its token starts with `shpat_`.
2. In **Settings → Stores**, click **Add store** and enter:
   - a name;
   - the `*.myshopify.com` domain;
   - the credentials;
   - the **most deletions per run** (25 by default; 0 holds every deletion for a person to release).
3. Press **Test**. It checks the connection and the four scopes (naming any that are missing), lists the store's sales channels and reads one product.

Credentials are encrypted and never shown again. To change one, edit the store and type the new value; leave it blank to keep the saved one.

A store with entries in the log can't be removed, so its history is kept. Turn it off instead.

## Sales channels

When a store is added, the tool picks its **Online Store**, **Facebook & Instagram**, **Shop** and **Google & YouTube** channels, if the store has them. Click **Choose** to change them.

The list shows every sales channel the app can see, by the name Shopify admin uses (for example *Online Store*); the four usual ones are marked *(usual)*. Opening **Choose** also refreshes the names shown for the store's saved channels. Active products on **no** channel are added to the ticked channels. A product already on any channel, including one not ticked here (for example Point of Sale), is left alone.

## Preview, then Live

Every new store starts in **Preview**. To go live:
1. From the **Overview**, press **Preview now** for the store.
2. In the **Log**, read the planned changes: the products it would add to channels and the drafts it would delete.
3. If they look right, turn on the store's **Mode** switch in Settings and confirm.

Switching a store to Live or back to Preview is recorded in the access log.

## Schedule

Turn on **Check every enabled store on a schedule** and choose daily or weekly, the time and the time zone. Each enabled store runs in its own mode, one after another, so a store in Preview only records what it would change.

## Salsify

- **Organization ID**: your Salsify organization (`s-…`).
- **Product list** (optional, recommended for large stores): a list holding the products to check. The tool reads it in one pass, which is much faster than one SKU at a time. SKUs not on the list are still looked up one by one.

Without a list, the tool looks up only the draft products, four at a time, and stops checking a product at its first SKU that isn't discontinued, so most drafts take a single look-up.
- **Status property** and **Value meaning discontinued**: by default *Inventory Status* and *Discontinued*. The value is matched ignoring case.
- **Before deleting a product, update Salsify** (on by default): the **property to set** (*Display on Website*) and its **value** (*No*), written on every SKU of the product before it's deleted from Shopify. A yes/no property is set to no. If Salsify can't be updated, the product isn't deleted. The key used must be allowed to **edit** products in Salsify.
  - **Variants' parent ID property** (*Parent ID*) and **Parent record suffix** (*P*): the family's parent record is the parent ID plus the suffix (IMPC3AM-70 → IMPC3AM-70P). It's updated only when every variant in the family is discontinued. Leave the property blank to never update parent records.
- **Whose Salsify key scheduled runs use**: anyone with a saved Salsify key (My Profile). A run someone starts from the Overview uses their own key if they have one.

## Notifications

Two emails go to the people listed here, each with its own switch (both on by default):
- **Held products**: a live run held products over its deletion cap, so someone needs to review and release them.
- **$0.00 prices**: a live run moved active products priced $0.00 to Draft, so someone needs to set the price and make them Active again.

The settings:
- **Send to**: one or more addresses, separated by commas. Needed while either email is on.
- **Reply-to**: where replies go, instead of the platform's sending mailbox. Optional.
- **Test held-products email** and **Test $0.00 email**: send a sample with example products to the addresses on the form, saved or not.

The emails are sent with the platform's Microsoft Graph email (Admin → Settings → Email). If that isn't set up, the card shows a warning and runs add a note instead. Each email, sent or failed, is recorded in the audit log.

## Product ID Sync

On the **Product ID Sync** tab:

1. **Stores**: give each store an **ID prefix** (e.g. `SpyderProducts.com`; no `|`) and turn its sync on. The store's connection (Settings → Stores) only needs to read products for this.
2. **Salsify property and schedule**:
   - the property for the IDs, which must be **multi-valued** in Salsify (a sync stops with an error otherwise);
   - the schedule (daily by default, off until turned on).

   The organization ID, the key scheduled syncs use and the Parent ID settings are the ones in Settings → Salsify. The key's owner needs edit rights in Salsify.
3. Run a **Preview** and check its records. Then switch the store's sync to **Live** and click **Sync now**.

Changing a store's prefix makes the next sync write the new value to every record. Values with the old prefix stay in Salsify.

## Permissions

| Permission | Allows |
|---|---|
| Tool access | Overview, Log and Exclusions, read only |
| Shopify Listing Manager: run now | Preview now and Run live now; deleting held products |
| Shopify Listing Manager: manage exclusions | Adding, importing and removing excluded SKUs |
| Shopify Listing Manager: manage tool settings | This Settings tab |
