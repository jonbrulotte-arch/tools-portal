The Salsify Task Manager runs recurring jobs that keep our product content in Salsify in order. Its first job is **Translations**: it translates each product's English content into French and Spanish and writes the translations to Salsify. This guide covers what it translates and when, the Translations tab and the Log. How to set it up is in *Salsify Task Manager: settings*.

## Which products

A run reads every Salsify product that isn't **Discontinued** (its Inventory Status).

**Translation Language** says which languages a product gets. It can list one language or several (for example *French* and *Spanish*); **Both** means every language the tool knows.

When a product's Translation Language is **blank**, the run sets it to every language in Settings (today French and Spanish), then translates the product. The language is set in the same Salsify update as the translations, and shows in the Log as *Languages added*. Two exceptions:
- A product with no English in any of the properties below is left alone until it has some.
- If none of its translations can be made (for example Google is refusing requests), the language isn't set either; the next run tries again.

A Translation Language that only names a language the tool doesn't know (for example *German*) isn't changed; the run's notes list it.

## What's translated

For each of these properties, the English (en-US) value is translated into each language the product lists:

- Item Name
- Color
- Product Description
- Feature Bullets
- Material
- Size
- Warning Description

French is written to the **fr-CA** locale and Spanish to **es-MX**. The English is only read, never changed. When a property's English is blank, it's left alone, and an existing translation is never cleared.

Lists (such as Feature Bullets) are translated item by item, keeping the order. A line written as *Heading | text* (as in Warning Description) is translated on each side of the **|**, so the format is kept. Text with no letters, such as a size of *12* or *3/4*, is copied as it is.

## When a value is translated

For each property and each language:

| The language's value | What happens |
|---|---|
| Blank | Translated (**Missing**). |
| Already there, and the tool hasn't seen it before | Kept as it is. The tool records the English it goes with (**Recorded**). |
| Already there, and its English has changed since | Translated again, replacing the old translation (**English changed**). |
| Already there, English unchanged | Left alone (**Up to date**). |

So a translation someone has corrected by hand in Salsify stays, until the English it was made from changes.

The **first run** records the translations that are already in Salsify, and fully translates the products whose Translation Language was blank (about 2,700 when this was set up), so it takes several hours. Later runs only translate what's missing or what changed, so they're much quicker.

Translations are written straight to Salsify; there's no review step. Every value written is in the Log with the value it replaced, so a wrong translation can be found and corrected in Salsify.

## The Translations tab

- **Run now** starts a run straight away (you need the *run now* permission). A run of every product can take a while; progress shows in the Recent runs table. **Stop** ends it after the product it's on.
- The **Schedule** line shows when the next scheduled run is (if the schedule is on).
- **Recent runs** lists the last 25 runs:
  - **Products**: products read, and how many were updated;
  - **Languages added**: products whose blank Translation Language was set to every language;
  - **Translated**: values written;
  - **Recorded**: existing translations recorded as current;
  - **Up to date**: products with nothing to translate;
  - **Failed**: values that couldn't be translated or written. They're tried again next run.
  
  **Log** opens that run's values.

A run you start uses your own Salsify key (from **My Profile**) when you have one; otherwise the key chosen in Settings. The key needs edit rights in Salsify.

## Google Translate

Translations come from the same free Google Translate service the old Python script used. Google can turn away requests when it's used heavily. A run then waits and tries again. If it keeps failing (5 values in a row), the run stops with a message, and the next run carries on where it left off. English is never written into a French or Spanish field in place of a translation.

## The Log

The **Log** tab lists every value written to Salsify (or that failed), newest first:
- the SKU (a link to the product in Salsify);
- the property and language;
- the English, the translation, and the value it replaced;
- why it was translated (Missing or English changed), and the result, with the reason for a failure.

A product whose Translation Language was filled in also has a *Languages added* row, showing the languages set.

Filter by property, language, why, result, dates or SKU. **Export to Excel** downloads the filtered list. Values that were recorded or up to date aren't listed. Log entries are kept for 180 days.
