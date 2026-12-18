// The ⓘ explanations on the Salsify Task Manager's pages, in one place so they stay consistent.

export const HELP = {
  products:
    "Every Salsify product whose Inventory Status isn't Discontinued (the property names are in Settings → Salsify). A product with a blank Translation Language is given every language in Settings, then translated; one with no English content yet is left alone until it has some.",
  languagesAdded: "Products whose Translation Language was blank and was set to every language in Settings (in the same update as their translations).",
  rules:
    "For each property and each language the product lists: if the language has no value, the English is translated (Missing). If the English changed since it was last translated, it's translated again (English changed), replacing the old translation. Otherwise the value is left as it is, so a translation someone corrected by hand stays.",
  baselined:
    "Values that already had a translation the first time the tool saw them. They're kept as they are, and the tool remembers the English they go with; only a later change to that English gets them translated again.",
  translated: "Values translated by Google Translate and written to Salsify in this run.",
  skipped: "Products with nothing to translate: every value is up to date, or a product's English is blank.",
  failed: "Values that couldn't be translated or written. Nothing is recorded for them, so the next run tries again. The Log has the reason.",
  google:
    "The same free Google Translate service the old script used (no API key). It can refuse requests if it's used heavily; the run then stops after 5 failures in a row and the next run carries on where it left off. English is never written into a French or Spanish field.",
  lists: "A list property (Feature Bullets, Material, Warning Description) is translated item by item, keeping the order. A line like “Warning | text” is translated on each side of the | so the format survives.",
  key: "The Salsify key needs edit rights. A run you start uses your own key from My Profile when you have one; scheduled runs use the key of the person chosen here.",
  locale: "The Salsify locale the translation is written to, e.g. fr-CA. It must match the locale set up in Salsify.",
  google_code: "Google Translate's code for the language, e.g. fr for French or es for Spanish.",
  language_name: "As written in the Translation Language property, e.g. French. “Both” or “All” there means every language in this table.",
  test: "Reads one product from Salsify and shows what a run would write, without writing anything. Turn on “Translate every value” to see Google's translation of values that are already up to date too.",
} as const;
