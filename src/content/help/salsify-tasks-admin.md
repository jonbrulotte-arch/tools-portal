For managers of the Salsify Task Manager: people with the tool's **Manage tool settings** permission, and Super Admins. It covers the Salsify settings, the properties and languages, the schedule and **Test translation**. How a run decides what to translate is in *Salsify Task Manager: guide*.

## Permissions

- **Use** the tool (see the Translations and Log tabs): tool access, given in Admin → Roles or per user.
- **Run now** and **Stop**: the *Salsify Task Manager: run now* permission.
- **Settings** and **Test translation**: *Manage tool settings*.

## Salsify

- **Organization ID**: your Salsify organization (it starts with `s-`). Until it's saved, the one the Shopify Listing Manager uses is filled in.
- **Language property**: lists the languages a product needs (default *Translation Language*). When it's blank on a product that has English content, a run sets it to every language in the Languages table, then translates. The Salsify key needs to be able to edit this property too.
- **Status property** and **Leave out products with this status**: by default, products whose *Inventory Status* is *Discontinued* are left out.
- **Whose Salsify key scheduled runs use**: only people who saved a Salsify key in **My Profile** are listed. A run someone starts uses their own key when they have one. The key needs **edit rights** in Salsify, since runs write the translations.

## Properties and languages

- **Properties**: one per line, exactly as named in Salsify. Each must be a *localized* property in Salsify (one value per locale). The defaults are Item Name, Color, Product Description, Feature Bullets, Material, Size and Warning Description.
- **Translate from**: the Salsify locale the English is read from (default *en-US*). It's never written to.
- **Languages**: each has:
  - a **Name**, as written in the language property (for example *French*);
  - its **Salsify locale**, where translations are written (for example *fr-CA*); it must match the locale set up in Salsify;
  - its **Google code** (for example *fr*).

  The defaults are French (fr-CA, fr) and Spanish (es-MX, es). To add a language, add a row, then use that name in the language property in Salsify.

Changing a property list or a language doesn't retranslate anything already done; a new language or property is filled in where it's missing on the next run. Adding a language here doesn't add it to products whose Translation Language is already set; only blank ones get every language.

## Schedule

Off by default. Turn it on and pick daily or weekly, the time and the time zone. A scheduled run is skipped while another run is going. Runs are also started with **Run now** on the Translations tab.

## Test translation

Before the first run, try a product:
1. Save the settings.
2. Enter a SKU and press **Test**.

The test reads the product from Salsify and shows, for each property and language:
- the English;
- the value there now;
- Google's translation;
- what a run would do: *Would translate*, *Kept (recorded as current)* or *Up to date*.

When the product's Translation Language is blank, the test also says which languages a run would set.

Nothing is written to Salsify. Turn on **Translate every value** to see Google's translation of values that are already up to date too (handy for checking quality). The test also checks that the server can reach Google Translate.

## Google Translate limits

The tool uses Google Translate's free web service (the one the *deep_translator* Python package uses), so there's no API key or cost. It sends about three requests a second, one at a time. A long description (over 4,500 characters) is sent in parts.

Google can turn away requests from a server that uses it heavily. The run retries with pauses; after 5 failures in a row it stops, and the next run carries on. If that keeps happening, run less often or ask for a paid Google Cloud Translation key to be added (the tool is built so another translation service can be plugged in).

## What's stored

- **Runs**: when, who, and the counts.
- **The Log**: each value written (or failed), with the English and the value replaced. Kept 180 days.
- **What each translation was made from**: a fingerprint (a hash) of the English, per product, property and language. It's how the tool notices the English changed. No product text is kept for this.

Product content isn't stored beyond the Log, and no personal information is stored.
