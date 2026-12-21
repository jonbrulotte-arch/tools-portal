import { USPS_NONSTANDARD_DEFAULTS } from "@/lib/shipping/dims";
import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/crypto";
import { logAudit } from "@/lib/audit";
import { WALMART_EVENT_TYPES, type Delivery, type WalmartEventType } from "@/lib/walmart-comms/types";

export type BrandingSettings = {
  siteName: string;
  accentWord: string; // trailing word(s) of siteName highlighted in blue-400 when no logo
  tagline: string;
  hasLogo: boolean;
  logoVersion: number;
};

export type EmailSettings = {
  tenantId: string;
  clientId: string;
  encClientSecret: string | null;
  senderAddress: string;
  senderName: string;
};

export type SecuritySettings = {
  maxFailedLogins: number;
  lockoutMinutes: number;
  inviteExpiryHours: number;
  resetExpiryMinutes: number;
};

export type BackupSettings = {
  schedule: "off" | "daily" | "weekly";
  hour: number; // 0-23, in `timezone`
  timezone: string; // IANA zone the hour is in (the server clock is UTC)
  weekday: number; // 0=Sunday, used when weekly
  retention: number; // number of scheduled backups to keep
};

/** Admin presets for the Shopify New Discount form; locked groups can't be changed by regular users. */
export type ShopifyDiscountFormSettings = {
  minimum: { type: "none" | "subtotal" | "quantity"; value: number | null; locked: boolean };
  usageLimit: { enabled: boolean; count: number; locked: boolean };
  oncePerCustomer: { enabled: boolean; locked: boolean };
  combinesWith: { productDiscounts: boolean; orderDiscounts: boolean; shippingDiscounts: boolean; locked: boolean };
};

/** Shipping Rates Generator configuration (secrets encrypted). */
export type ShippingOrigin = { code: string; name: string; zip: string };
export type ShippingRatesSettings = {
  origins: ShippingOrigin[];
  /** UPS shipper account (6 chars after "1Z" in tracking numbers) → origin code. */
  upsAccounts: Record<string, string>;
  /** Warehouse code → the UPS account used for live quotes. Default: the first mapped account. */
  upsRatingAccounts: Record<string, string>;
  /** Each UPS account's own API credentials (its developer.ups.com app), encrypted. */
  upsCredentials: Record<string, UpsCredentials>;
  /** Destination ZIP to quote per origin and zone; missing entries use an automatic choice. */
  quoteZips: Record<string, Record<string, string>>;
  uspsMaxLb: number;
  upsMaxLb: number;
  mode: "simulated" | "live";
  /** Shared UPS options; credentials are per account in upsCredentials. */
  ups: { environment: "production" | "test"; apiVersion: string };
  endicia: { requesterId: string; accountId: string; encPassPhrase: string | null; endpoint: string };
  /** Automatic quote run (weekly or daily). */
  schedule: ShippingSchedule;
  /** Pull the Ship Cost History report from Mango automatically. */
  mangoImport: MangoImportSettings;
  /** Products tab: weekly live rates for a Salsify list. */
  productRates: ProductRatesSettings;
  /** Stock and recent shipments per item, read from Mango's inventory page (for the blended shipping cost). */
  mangoInventory: MangoInventorySettings;
  /** Mango's order search page, for cost report orders whose items the export didn't carry. */
  mangoOrders: { enabled: boolean; url: string };
  /** Weekly push of the blended cost to a Salsify property (one multi-value property: cost, note, cheapest carrier, date). */
  salsifyPush: SalsifyPushSettings;
  /** Refresh the USPS zone chart from USPS's online Domestic Zone Chart on a schedule (weekly or monthly). */
  zoneRefresh: ZoneRefreshSettings;
  /** Salsify product lookup. Each user's API key lives in their own profile, not here. */
  salsify: { orgId: string; fields: SalsifyFieldMap };
  /** How the blended cost (and the reality check) picks carriers and prices UPS. */
  blend: BlendSettings;
  /**
   * Channels that deliver to businesses (UPS reference 5, else marketplace; case-insensitive): only their packages keep
   * the destination company. Every other package shows as "<channel> customer", so no person's name is ever stored.
   */
  businessChannels?: string[];
};
/**
 * Blended cost method. `carrierMethod`: "actual-mix" splits each warehouse's packages between UPS and USPS the way
 * the cost report shows it really shipped them at that weight; "cheapest" assumes every package takes the cheaper
 * carrier. `upsSurcharges` adds each warehouse's UPS surcharge ratio from the cost report to UPS quotes;
 * `upsQuotesIncludeFuel` says the quotes already carry the fuel surcharge (so fuel isn't added twice).
 * `channels`: when enabled, only packages and shipments from these channels (UPS reference 5, else the marketplace;
 * case-insensitive) feed the model; those with no channel are left out. Off: every prepaid package counts.
 */
/**
 * Packages whose customer paid freight to expedite: "net" counts them like any order, less what customers paid;
 * "full" counts them like any order; "exclude" leaves them out of the carrier mix and the reality check.
 */
export type ExpeditedMethod = "net" | "full" | "exclude";
export type BlendSettings = {
  carrierMethod: "actual-mix" | "cheapest";
  upsSurcharges: boolean;
  upsQuotesIncludeFuel: boolean;
  channels?: ChannelFilter;
  expedited?: ExpeditedMethod;
  /** Count warranty replacements (WARRORD orders) in the warehouse mixes; they can't be tied to a product (default on). */
  warranty?: boolean;
  /** USPS Ground Advantage nonstandard fees, added to USPS prices from the product's box size. */
  uspsNonstandard?: UspsNonstandardSettings;
};
/** USPS nonstandard fees in dollars: longest side over 22" (up to 30"), over 30", and over 2 cubic feet. */
export type UspsNonstandardSettings = { enabled: boolean; length22: number; length30: number; volume: number };
export { USPS_NONSTANDARD_DEFAULTS };
export type ChannelFilter = { enabled: boolean; include: string[] };
export type UpsCredentials = { encClientId: string | null; encClientSecret: string | null };
/** Automatic Ship Cost History import from Mango's export (rolling date range, on a schedule). */
/** Mango inventory page import: URL, which Mango site number is which warehouse, and a daily/weekly schedule. */
export type MangoInventorySettings = { enabled: boolean; url: string; sites: Record<string, string>; frequency: "daily" | "weekly"; weekday: number; hour: number; timezone: string };
/** Blended cost → Salsify: the property and the schedule. */
export type SalsifyPushSettings = { enabled: boolean; property: string; frequency: "daily" | "weekly"; weekday: number; hour: number; timezone: string };
/** USPS zone chart refresh: weekly (weekday) or monthly (monthday 1–28), at an hour in a time zone. */
export type ZoneRefreshSettings = { enabled: boolean; frequency: "weekly" | "monthly"; weekday: number; monthday: number; hour: number; timezone: string };
export type MangoImportSettings = { enabled: boolean; url: string; days: number; frequency: "daily" | "weekly"; weekday: number; hour: number; timezone: string; keepReports: number };
/** Products tab: weekly live rates for every product on a Salsify list. */
export type ProductRatesSettings = {
  enabled: boolean;
  listId: string;
  /** Whose saved Salsify key scheduled runs use (keys stay per user, encrypted). */
  keyUserId: string | null;
  frequency: "daily" | "weekly";
  weekday: number;
  hour: number;
  timezone: string;
  keepRuns: number;
};
export type ShippingSchedule = { enabled: boolean; frequency: "daily" | "weekly"; weekday: number; hour: number; timezone: string; keepRuns: number };
/** Salsify property names to read (case-sensitive, as shown in Salsify). */
export type SalsifySizeFields = { weight: string; length: string; width: string; height: string };
export type SalsifyFieldMap = SalsifySizeFields & {
  name: string;
  packaging: string;
  /** Used when the main weight/size fields are incomplete for a part (e.g. the UPC/retail package values). */
  fallback: SalsifySizeFields;
};

/** Automated Emails (EDI): its own Microsoft Graph sender and one SQL Server connection (secrets encrypted). */
export type AutoEmailSettings = {
  enabled: boolean;
  intervalMinutes: number;
  maxRowsPerEmail: number;
  keyRetentionDays: number;
  logRetentionDays: number;
  dateFormat: "MM/DD/YYYY" | "YYYY-MM-DD" | "DD/MM/YYYY";
  timezone: string;
  // tenant ID, client ID and SQL login are kept encrypted and never sent to the browser, like the secrets
  graph: { encTenantId: string | null; encClientId: string | null; encClientSecret: string | null; senderAddress: string; senderName: string };
  /** authType "windows" signs in with a domain account (NTLM, like SSMS "Windows Authentication"); "sql" uses a SQL Server login. */
  sql: { server: string; port: number; database: string; authType: "sql" | "windows"; domain: string; encUser: string | null; encPassword: string | null; encrypt: boolean; trustServerCertificate: boolean };
  /** Emails these addresses when a scheduled check fails (first failure, a daily reminder, and when it works again). */
  alerts: { enabled: boolean; to: string[] };
};

/** A daily or weekly job at a set hour, in a time zone. */
export type JobSchedule = { enabled: boolean; frequency: "daily" | "weekly"; weekday: number; hour: number; timezone: string };

/** Packaging Configurator: fit rules, its own Salsify list and fields, and the sync and push schedules. */
export type PackagingSettings = {
  engine: {
    /** Global DIM divisor (a shipping method can override it). */
    dimDivisor: number;
    /** Share of a box's volume several items can fill (0.1–1). */
    packEfficiency: number;
    /** Shipments at or above this actual weight need LTL freight (lb). */
    ltlThreshold: number;
    /** Added to each product side when checking a fit (in). */
    fitClearance: number;
  };
  salsify: {
    /** Blank uses the organization set in the Shipping Rates Generator. */
    orgId: string;
    listId: string;
    /** Whose saved Salsify key scheduled syncs and pushes use. */
    keyUserId: string | null;
    /** Salsify property names (case-sensitive). Size in inches, weight in lb; flags read yes/no, true/false or 1/0. */
    fields: {
      name: string;
      length: string;
      width: string;
      height: string;
      weight: string;
      upc: string;
      foldable: string;
      shipsOwn: string;
      /** The product as it ships today (its packaged size and weight), compared in the Packaging review. Optional. */
      packedLength: string;
      packedWidth: string;
      packedHeight: string;
      packedWeight: string;
    };
    /**
     * Case Pack Program SKUs (`<core>-CASE-<qty>`): sized from the core SKU's record. A quantity equal to the core's
     * inner or master carton quantity ships in that carton; any other quantity is that many units of the core SKU.
     */
    casePack: {
      statusProperty: string;
      statusValue: string;
      innerQuantity: string;
      innerLength: string;
      innerWidth: string;
      innerHeight: string;
      innerWeight: string;
      masterQuantity: string;
      masterLength: string;
      masterWidth: string;
      masterHeight: string;
      masterWeight: string;
    };
  };
  /** Reading the product list from Salsify. The analysis runs after every sync. */
  sync: JobSchedule;
  /** Writing each product's calculated shipping size and weight back to Salsify. */
  push: JobSchedule & {
    properties: { length: string; width: string; height: string; weight: string };
    /** Push right after each scheduled sync's analysis (one schedule: read Salsify, find the best fits, write them back). */
    afterSync: boolean;
  };
};

/** Shopify Listing Manager: its schedule and how it reads Inventory Status from Salsify (its stores are in their own table). */
export type ShopifyListingsSettings = {
  /** When every enabled store is checked. */
  schedule: JobSchedule;
  salsify: {
    orgId: string;
    /** Optional: a Salsify list to read in one go (faster than one product at a time). */
    listId: string;
    /** Whose saved Salsify key scheduled runs use. */
    keyUserId: string | null;
    /** The property (case-sensitive) and the value meaning the product is discontinued (case-insensitive). */
    property: string;
    discontinuedValue: string;
    /**
     * Before a product is deleted, set this property to this value on every one of its SKUs (so Salsify doesn't
     * publish it again). A boolean property gets false. If the update fails, the product isn't deleted.
     */
    hideOnDelete: boolean;
    hideProperty: string;
    hideValue: string;
    /**
     * Variants' parent: each SKU's `parentIdProperty` plus `parentSuffix` is the parent record (IMPC3AM-70 → IMPC3AM-70P),
     * which is set too when every variant in the family is discontinued. Blank property: parents aren't updated.
     */
    parentIdProperty: string;
    parentSuffix: string;
  };
  /**
   * Email (through the platform's Microsoft Graph email) to these recipients when a live run holds products over a
   * store's deletion cap (`enabled`), or moves active products priced $0.00 to Draft (`zeroPrice`).
   */
  notify: { enabled: boolean; zeroPrice: boolean; to: string[]; replyTo: string };
};

/** Walmart MP Comms Manager: its own Walmart API keys and Graph sender (encrypted), schedule and per-type email delivery. */
export type WalmartCommsSettings = {
  api: { encClientId: string | null; encClientSecret: string | null };
  /** Blank: the platform's email (Admin → Settings → Email) is used. */
  graph: { encTenantId: string | null; encClientId: string | null; encClientSecret: string | null; senderAddress: string; senderName: string };
  schedule: {
    enabled: boolean;
    /** Orders and returns are checked this often; items hourly; performance and Buy Box daily at `dailyHour`. */
    intervalMinutes: 5 | 15 | 30 | 60;
    /** The daily summary (digest types) goes out at this hour. */
    digestHour: number;
    /** Seller performance and Buy Box are read at this hour. */
    dailyHour: number;
    /** The weekly scorecard's day (0 = Sunday), sent at `digestHour`. */
    weeklyDay: number;
    timezone: string;
  };
  /** Recipients for any type without its own. */
  defaultTo: string[];
  types: Record<WalmartEventType, { delivery: Delivery; to: string[] }>;
  thresholds: {
    /** An order still not acknowledged this many hours after it was placed is alerted. */
    notAckHours: number;
    /** A SKU's Buy Box win rate (%) below this is alerted. */
    buyBoxMinWinRate: number;
  };
  /** Emails these addresses when a check of Walmart's API keeps failing (first failure, daily reminder, working again). */
  alerts: { enabled: boolean; to: string[] };
  /** Events older than this are deleted. */
  retentionDays: number;
};

/**
 * Shopify Listing Manager → Product ID Sync: the Salsify property for the IDs, and when it runs. The Salsify
 * organization, key and Parent ID settings are the Listing Manager's (`shopifyListings.salsify`).
 */
export type ProductIdSyncSettings = {
  /** A multi-value property: one "<store prefix>|<id>" value per store. */
  property: string;
  schedule: JobSchedule;
};

/**
 * Walmart MP Comms Manager → Item ID Sync: Walmart's Item report written to four Salsify properties (matched by
 * SKU = Salsify product ID). Its own key: the `walmartComms` PATCH rebuilds that object whole.
 */
export type WalmartItemSyncSettings = {
  orgId: string;
  /** Whose Salsify key scheduled runs use (a person starting a run uses their own when they have one). */
  keyUserId: string | null;
  properties: { itemId: string; itemName: string; status: string; category: string };
  /** The Item report version requested from Walmart. */
  reportVersion: string;
  mode: "PREVIEW" | "LIVE";
  schedule: JobSchedule;
};

/**
 * Walmart MP Comms Manager → SKU Clean Up: active Walmart listings whose Salsify status is Discontinued are retired.
 * The Salsify organization and key are Item ID Sync's (`walmartItemSync`).
 */
export type WalmartSkuCleanupSettings = {
  property: string;
  discontinuedValue: string;
  /** REVIEW: scans list the matches for a person to retire. LIVE: runs retire them (up to `maxPerRun`). */
  mode: "REVIEW" | "LIVE";
  /** A Live run that finds more than this retires none and waits for review. */
  maxPerRun: number;
  schedule: JobSchedule;
};

/** A language the Salsify Task Manager translates into: its Salsify locale and Google Translate's code. */
export type TranslationLanguage = {
  /** As written in the Translation Language property, e.g. "French". */
  name: string;
  /** The Salsify locale its values are written to, e.g. "fr-CA". */
  locale: string;
  /** Google Translate's language code, e.g. "fr". */
  google: string;
};

/** Salsify Task Manager → Translations: which products, which properties, which languages, and when it runs. */
export type SalsifyTasksSettings = {
  salsify: {
    orgId: string;
    /** Whose Salsify key scheduled runs use (a person starting a run uses their own when they have one). */
    keyUserId: string | null;
    /** Products with this value in the status property are left alone. */
    statusProperty: string;
    excludeValue: string;
    /** Lists the languages a product needs (blank: no translation). */
    languageProperty: string;
  };
  translations: {
    /** The localized properties translated from the source locale. */
    properties: string[];
    /** The locale translated from. */
    sourceLocale: string;
    languages: TranslationLanguage[];
    schedule: JobSchedule;
  };
};

type SettingsMap = {
  branding: BrandingSettings;
  email: EmailSettings;
  security: SecuritySettings;
  backup: BackupSettings;
  shopifyDiscountForm: ShopifyDiscountFormSettings;
  shippingRates: ShippingRatesSettings;
  autoEmails: AutoEmailSettings;
  packagingConfigurator: PackagingSettings;
  shopifyListings: ShopifyListingsSettings;
  walmartComms: WalmartCommsSettings;
  productIdSync: ProductIdSyncSettings;
  walmartItemSync: WalmartItemSyncSettings;
  walmartSkuCleanup: WalmartSkuCleanupSettings;
  salsifyTasks: SalsifyTasksSettings;
};

export const SETTING_DEFAULTS: SettingsMap = {
  branding: { siteName: "Tools Portal", accentWord: "Portal", tagline: "Internal tools for our team", hasLogo: false, logoVersion: 0 },
  email: {
    tenantId: process.env.MS_GRAPH_TENANT_ID ?? "",
    clientId: process.env.MS_GRAPH_CLIENT_ID ?? "",
    encClientSecret: null,
    senderAddress: process.env.MS_GRAPH_SENDER ?? "",
    senderName: "",
  },
  security: { maxFailedLogins: 5, lockoutMinutes: 15, inviteExpiryHours: 72, resetExpiryMinutes: 60 },
  backup: { schedule: "daily", hour: 2, timezone: "America/Los_Angeles", weekday: 0, retention: 14 },
  shopifyDiscountForm: {
    minimum: { type: "none", value: null, locked: false },
    usageLimit: { enabled: true, count: 1, locked: false },
    oncePerCustomer: { enabled: true, locked: false },
    combinesWith: { productDiscounts: false, orderDiscounts: false, shippingDiscounts: false, locked: false },
  },
  shippingRates: {
    origins: [
      { code: "LV", name: "Las Vegas, NV", zip: "89113" },
      { code: "GV", name: "Groveport, OH", zip: "43125" },
    ],
    upsAccounts: { "796305": "LV", W293F5: "LV", "9X0F56": "GV", "9X0F53": "GV" },
    upsRatingAccounts: {},
    // weekly, early Monday: UPS fuel surcharges change each Monday; base rates change only a few times a year
    schedule: { enabled: false, frequency: "weekly", weekday: 1, hour: 1, timezone: "America/Los_Angeles", keepRuns: 8 },
    // weekly at midnight Monday, an hour before the scheduled quote run, so each week's analysis pairs fresh costs with fresh quotes
    mangoImport: {
      enabled: false,
      url: "http://mango.jsproducts.com/qc-dims/public/excel/Reader/php/exshipcost",
      days: 90,
      frequency: "weekly",
      weekday: 1,
      hour: 0,
      timezone: "America/Los_Angeles",
      keepReports: 8,
    },
    // Sunday 1:00 AM, away from Monday's Mango import (12 AM) and quote run (1 AM)
    productRates: { enabled: false, listId: "", keyUserId: null, frequency: "weekly", weekday: 0, hour: 1, timezone: "America/Los_Angeles", keepRuns: 4 },
    // Site 0 is Las Vegas (Montessouri St), Site 3 is Ohio (Groveport); Site 1 Buffalo doesn't ship parcels
    // Monday 6 AM: after the Sunday Products run, the Monday Mango import and quote run, and the nightly inventory read
    salsifyPush: { enabled: false, property: "", frequency: "weekly", weekday: 1, hour: 6, timezone: "America/Los_Angeles" },
    mangoInventory: { enabled: true, url: "http://mango.jsproducts.com/orders/project-mango/current_inventory", sites: { LV: "0", GV: "3" }, frequency: "daily", weekday: 0, hour: 2, timezone: "America/Los_Angeles" },
    mangoOrders: { enabled: true, url: "http://mango.jsproducts.com/orders/project-mango/search" },
    // the 2nd of each month, 3 AM: USPS changes zones rarely (new charts take effect at the start of a month or quarter)
    zoneRefresh: { enabled: true, frequency: "monthly", weekday: 1, monthday: 2, hour: 3, timezone: "America/Los_Angeles" },
    blend: { carrierMethod: "actual-mix", upsSurcharges: true, upsQuotesIncludeFuel: true, channels: { enabled: false, include: [] }, expedited: "net", warranty: true, uspsNonstandard: USPS_NONSTANDARD_DEFAULTS },
    businessChannels: [],
    quoteZips: {},
    uspsMaxLb: 20,
    upsMaxLb: 150,
    mode: "simulated",
    upsCredentials: {},
    ups: { environment: "production", apiVersion: "v2403" },
    endicia: { requesterId: "", accountId: "", encPassPhrase: null, endpoint: "https://elstestserver.endicia.com/LabelService/EwsLabelService.asmx" },
    salsify: {
      orgId: "",
      fields: {
        name: "Item Name",
        weight: "Shipping Weight (Pounds)",
        length: "Shipping Length (Inches)",
        width: "Shipping Width (Inches)",
        height: "Shipping Height (Inches)",
        packaging: "Shipping Packaging Type",
        fallback: {
          weight: "UPC Weight (Pounds)",
          length: "UPC Length (Inches)",
          width: "UPC Width (Inches)",
          height: "UPC Height (Inches)",
        },
      },
    },
  },
  autoEmails: {
    enabled: true,
    intervalMinutes: 15,
    maxRowsPerEmail: 500,
    keyRetentionDays: 120,
    logRetentionDays: 180,
    dateFormat: "MM/DD/YYYY",
    timezone: "America/Los_Angeles",
    graph: { encTenantId: null, encClientId: null, encClientSecret: null, senderAddress: "", senderName: "" },
    sql: { server: "", port: 1433, database: "", authType: "sql", domain: "", encUser: null, encPassword: null, encrypt: true, trustServerCertificate: false },
    alerts: { enabled: true, to: ["edi@jsproducts.com"] },
  },
  packagingConfigurator: {
    engine: { dimDivisor: 139, packEfficiency: 0.7, ltlThreshold: 150, fitClearance: 0.5 },
    salsify: {
      orgId: "",
      listId: "",
      keyUserId: null,
      fields: {
        name: "Item Name",
        length: "UPC Length (Inches)",
        width: "UPC Width (Inches)",
        height: "UPC Height (Inches)",
        weight: "UPC Weight (Pounds)",
        upc: "UPC",
        foldable: "Foldable",
        shipsOwn: "Ships in Own Packaging",
        packedLength: "Shipping Length (Inches)",
        packedWidth: "Shipping Width (Inches)",
        packedHeight: "Shipping Height (Inches)",
        packedWeight: "Shipping Weight (Pounds)",
      },
      casePack: {
        statusProperty: "Inventory Status",
        statusValue: "Case Pack Program",
        innerQuantity: "Inner Carton Quantity",
        innerLength: "Inner Carton Length (Inches)",
        innerWidth: "Inner Carton Width (Inches)",
        innerHeight: "Inner Carton Height (Inches)",
        innerWeight: "Inner Carton Weight (Pounds)",
        masterQuantity: "Master Carton Quantity",
        masterLength: "Master Carton Length (Inches)",
        masterWidth: "Master Carton Width (Inches)",
        masterHeight: "Master Carton Height (Inches)",
        masterWeight: "Master Carton Weight (Pounds)",
      },
    },
    // nightly at 3 AM, after the Shipping Rates jobs
    sync: { enabled: false, frequency: "daily", weekday: 1, hour: 3, timezone: "America/Los_Angeles" },
    push: {
      enabled: false,
      frequency: "weekly",
      weekday: 1,
      hour: 7,
      timezone: "America/Los_Angeles",
      properties: { length: "Calculated Shipping Length (Inches)", width: "Calculated Shipping Width (Inches)", height: "Calculated Shipping Height (Inches)", weight: "Calculated Shipping Weight (Pounds)" },
      afterSync: false,
    },
  },
  shopifyListings: {
    // off until a store is set up; daily at 5 AM once on
    schedule: { enabled: false, frequency: "daily", weekday: 1, hour: 5, timezone: "America/Los_Angeles" },
    salsify: { orgId: "", listId: "", keyUserId: null, property: "Inventory Status", discontinuedValue: "Discontinued", hideOnDelete: true, hideProperty: "Display on Website", hideValue: "No", parentIdProperty: "Parent ID", parentSuffix: "P" },
    notify: { enabled: true, zeroPrice: true, to: ["ecommerce@jsproducts.com"], replyTo: "jbrulotte@jsproducts.com" },
  },
  walmartComms: {
    api: { encClientId: null, encClientSecret: null },
    graph: { encTenantId: null, encClientId: null, encClientSecret: null, senderAddress: "", senderName: "" },
    // off until the API keys are set
    schedule: { enabled: false, intervalMinutes: 15, digestHour: 7, dailyHour: 6, weeklyDay: 1, timezone: "America/Los_Angeles" },
    defaultTo: [],
    types: Object.fromEntries(WALMART_EVENT_TYPES.map((t) => [t.key, { delivery: t.defaultDelivery as Delivery, to: [] as string[] }])) as unknown as WalmartCommsSettings["types"],
    thresholds: { notAckHours: 12, buyBoxMinWinRate: 50 },
    alerts: { enabled: false, to: [] },
    retentionDays: 180,
  },
  productIdSync: {
    property: "Shopify Product ID",
    // off until a store is set up; daily at 4 AM once on
    schedule: { enabled: false, frequency: "daily", weekday: 1, hour: 4, timezone: "America/Los_Angeles" },
  },
  walmartItemSync: {
    orgId: "",
    keyUserId: null,
    properties: { itemId: "WM.com MP Item ID", itemName: "WM.com MP Item Name", status: "WM.com MP Status", category: "WM.com MP Category" },
    reportVersion: "v6",
    mode: "PREVIEW",
    // off until set up; daily at 5 AM once on
    schedule: { enabled: false, frequency: "daily", weekday: 1, hour: 5, timezone: "America/Los_Angeles" },
  },
  walmartSkuCleanup: {
    property: "Inventory Status",
    discontinuedValue: "Discontinued",
    mode: "REVIEW",
    maxPerRun: 50,
    // off until set up; Mondays at 6 AM once on
    schedule: { enabled: false, frequency: "weekly", weekday: 1, hour: 6, timezone: "America/Los_Angeles" },
  },
  salsifyTasks: {
    salsify: { orgId: "", keyUserId: null, statusProperty: "Inventory Status", excludeValue: "Discontinued", languageProperty: "Translation Language" },
    translations: {
      properties: ["Item Name", "Color", "Product Description", "Feature Bullets", "Material", "Size", "Warning Description"],
      sourceLocale: "en-US",
      languages: [
        { name: "French", locale: "fr-CA", google: "fr" },
        { name: "Spanish", locale: "es-MX", google: "es" },
      ],
      // off until set up; daily at 2 AM once on
      schedule: { enabled: false, frequency: "daily", weekday: 1, hour: 2, timezone: "America/Los_Angeles" },
    },
  },
};

/** Fills nested Walmart settings (and notification types) added after a value was first saved. */
export function normalizeWalmartComms(s: WalmartCommsSettings): WalmartCommsSettings {
  const d = SETTING_DEFAULTS.walmartComms;
  const types = Object.fromEntries(WALMART_EVENT_TYPES.map((t) => [t.key, { ...d.types[t.key], ...s.types?.[t.key] }])) as WalmartCommsSettings["types"];
  return { ...d, ...s, api: { ...d.api, ...s.api }, graph: { ...d.graph, ...s.graph }, schedule: { ...d.schedule, ...s.schedule }, thresholds: { ...d.thresholds, ...s.thresholds }, alerts: { ...d.alerts, ...s.alerts }, types };
}

/** Fills nested Listing Manager settings added after a value was first saved. */
function withListingDefaults(s: ShopifyListingsSettings): ShopifyListingsSettings {
  const d = SETTING_DEFAULTS.shopifyListings;
  return { schedule: { ...d.schedule, ...s.schedule }, salsify: { ...d.salsify, ...s.salsify }, notify: { ...d.notify, ...s.notify } };
}

export async function getSetting<K extends keyof SettingsMap>(key: K): Promise<SettingsMap[K]> {
  const row = await prisma.setting.findUnique({ where: { key } });
  const stored = (row?.value ?? {}) as Partial<SettingsMap[K]>;
  const merged = { ...SETTING_DEFAULTS[key], ...stored };
  if (key === "autoEmails") return normalizeAutoEmails(merged as AutoEmailSettings) as SettingsMap[K];
  if (key === "packagingConfigurator") return withPackagingDefaults(merged as PackagingSettings) as SettingsMap[K];
  if (key === "walmartComms") return normalizeWalmartComms(merged as WalmartCommsSettings) as SettingsMap[K];
  if (key === "shopifyListings") return withListingDefaults(merged as ShopifyListingsSettings) as SettingsMap[K];
  if (key === "productIdSync") {
    const d = SETTING_DEFAULTS.productIdSync;
    const m = merged as ProductIdSyncSettings;
    return { property: m.property || d.property, schedule: { ...d.schedule, ...m.schedule } } as SettingsMap[K];
  }
  if (key === "walmartItemSync") {
    const d = SETTING_DEFAULTS.walmartItemSync;
    const m = merged as WalmartItemSyncSettings;
    return { ...m, reportVersion: m.reportVersion || d.reportVersion, properties: { ...d.properties, ...m.properties }, schedule: { ...d.schedule, ...m.schedule } } as SettingsMap[K];
  }
  if (key === "walmartSkuCleanup") {
    const d = SETTING_DEFAULTS.walmartSkuCleanup;
    const m = merged as WalmartSkuCleanupSettings;
    return { ...m, property: m.property || d.property, discontinuedValue: m.discontinuedValue || d.discontinuedValue, maxPerRun: m.maxPerRun || d.maxPerRun, schedule: { ...d.schedule, ...m.schedule } } as SettingsMap[K];
  }
  if (key === "salsifyTasks") {
    const d = SETTING_DEFAULTS.salsifyTasks;
    const m = merged as SalsifyTasksSettings;
    const t = { ...d.translations, ...m.translations };
    return { salsify: { ...d.salsify, ...m.salsify }, translations: { ...t, schedule: { ...d.translations.schedule, ...t.schedule } } } as SettingsMap[K];
  }
  return (key === "shippingRates" ? withShippingDefaults(merged as ShippingRatesSettings) : merged) as SettingsMap[K];
}

type LegacyUps = ShippingRatesSettings["ups"] & { clientId?: string; encClientSecret?: string | null };

/** The account that quotes for a warehouse: the chosen one if it's mapped there, else the first mapped (same rule as upsAccountFor). */
function quotingAccount(s: Pick<ShippingRatesSettings, "upsAccounts" | "upsRatingAccounts">, origin: string): string | null {
  const chosen = s.upsRatingAccounts?.[origin];
  if (chosen && s.upsAccounts?.[chosen] === origin) return chosen;
  return Object.entries(s.upsAccounts ?? {}).find(([, o]) => o === origin)?.[0] ?? null;
}

/**
 * Credentials used to be one shared pair on `ups`. Each account now has its own, so the old pair moves to the first
 * warehouse's quoting account (the one it was used for), only while no account has credentials yet.
 */
function moveLegacyUpsCredentials(s: ShippingRatesSettings): Pick<ShippingRatesSettings, "ups" | "upsCredentials"> {
  const { clientId, encClientSecret, ...ups } = { ...SETTING_DEFAULTS.shippingRates.ups, ...s.ups } as LegacyUps;
  const upsCredentials = { ...s.upsCredentials };
  const account = s.origins?.[0] ? quotingAccount(s, s.origins[0].code) : null;
  if ((clientId?.trim() || encClientSecret) && account && !Object.keys(upsCredentials).length) {
    upsCredentials[account] = { encClientId: encOrNull(clientId), encClientSecret: encClientSecret ?? null };
  }
  return { ups, upsCredentials };
}

/** Run at startup: moves the old shared UPS credentials onto their account and saves the result. Returns that account. */
export async function migrateUpsCredentials(): Promise<string | null> {
  const row = await prisma.setting.findUnique({ where: { key: "shippingRates" } });
  const stored = (row?.value ?? null) as { ups?: LegacyUps; upsCredentials?: Record<string, UpsCredentials> } | null;
  if (!stored?.ups || (stored.ups.clientId === undefined && stored.ups.encClientSecret === undefined)) return null;
  const before = new Set(Object.keys(stored.upsCredentials ?? {}));
  const value = await getSetting("shippingRates");
  await prisma.setting.update({ where: { key: "shippingRates" }, data: { value: value as object } });
  const account = Object.keys(value.upsCredentials).find((a) => !before.has(a)) ?? null;
  await logAudit({ action: "shipping.ups_credentials_migrated", category: "SETTINGS", actorEmail: "system", targetType: "Setting", targetId: "shippingRates", metadata: { account }, ip: null, userAgent: null });
  return account;
}

/** Fills nested settings added after a value was first saved (e.g. the Salsify fallback fields). */
function withShippingDefaults(s: ShippingRatesSettings): ShippingRatesSettings {
  const d = SETTING_DEFAULTS.shippingRates.salsify;
  const fields = { ...d.fields, ...s.salsify?.fields };
  const { ups, upsCredentials } = moveLegacyUpsCredentials(s);
  return {
    ...s,
    ups,
    upsCredentials,
    schedule: { ...SETTING_DEFAULTS.shippingRates.schedule, ...s.schedule },
    mangoImport: { ...SETTING_DEFAULTS.shippingRates.mangoImport, ...s.mangoImport },
    productRates: { ...SETTING_DEFAULTS.shippingRates.productRates, ...s.productRates },
    mangoInventory: { ...SETTING_DEFAULTS.shippingRates.mangoInventory, ...s.mangoInventory },
    mangoOrders: { ...SETTING_DEFAULTS.shippingRates.mangoOrders, ...s.mangoOrders },
    salsifyPush: { ...SETTING_DEFAULTS.shippingRates.salsifyPush, ...s.salsifyPush },
    zoneRefresh: { ...SETTING_DEFAULTS.shippingRates.zoneRefresh, ...s.zoneRefresh },
    blend: { ...SETTING_DEFAULTS.shippingRates.blend, ...s.blend, channels: { enabled: false, include: [], ...s.blend?.channels }, uspsNonstandard: { ...USPS_NONSTANDARD_DEFAULTS, ...s.blend?.uspsNonstandard } },
    salsify: { ...d, ...s.salsify, fields: { ...fields, fallback: { ...d.fields.fallback, ...s.salsify?.fields?.fallback } } },
  };
}

export async function setSetting<K extends keyof SettingsMap>(key: K, patch: Partial<SettingsMap[K]>): Promise<SettingsMap[K]> {
  const current = await getSetting(key);
  const value = { ...current, ...patch };
  await prisma.setting.upsert({
    where: { key },
    create: { key, value: value as object },
    update: { value: value as object },
  });
  return value;
}

/** Branding for the current request (deduped per render). */
export const getBranding = cache(async (): Promise<BrandingSettings> => {
  try {
    return await getSetting("branding");
  } catch {
    return SETTING_DEFAULTS.branding;
  }
});

export function logoUrl(b: BrandingSettings) {
  return b.hasLogo ? `/api/branding/logo?v=${b.logoVersion}` : null;
}

/** Split the site name into [lead, accent] so the accent can be highlighted. */
export function splitSiteName(b: Pick<BrandingSettings, "siteName" | "accentWord">): [string, string] {
  const name = b.siteName.trim();
  const accent = b.accentWord.trim();
  if (accent && name.endsWith(accent) && name.length > accent.length) {
    return [name.slice(0, name.length - accent.length), accent];
  }
  return [name, ""];
}

type LegacyAutoEmailCreds = { graph?: { tenantId?: string; clientId?: string }; sql?: { user?: string } };
const encOrNull = (v: string | undefined) => (v && v.trim() ? encrypt(v.trim()) : null);

/** Fills nested defaults and moves values saved before they were encrypted (tenant ID, client ID, SQL login) into encrypted fields. */
export function normalizeAutoEmails(a: AutoEmailSettings): AutoEmailSettings {
  const d = SETTING_DEFAULTS.autoEmails;
  const legacy = a as AutoEmailSettings & LegacyAutoEmailCreds;
  const { tenantId, clientId, ...graph } = { ...d.graph, ...legacy.graph } as AutoEmailSettings["graph"] & { tenantId?: string; clientId?: string };
  const { user, ...sql } = { ...d.sql, ...legacy.sql } as AutoEmailSettings["sql"] & { user?: string };
  return {
    ...a,
    graph: { ...graph, encTenantId: graph.encTenantId ?? encOrNull(tenantId), encClientId: graph.encClientId ?? encOrNull(clientId) },
    sql: { ...sql, encUser: sql.encUser ?? encOrNull(user) },
    alerts: { ...d.alerts, ...a.alerts },
  };
}

/** Run at startup: re-saves Automated Emails settings that still hold plain-text credentials, encrypting them. */
export async function migrateAutoEmailCredentials(): Promise<boolean> {
  const row = await prisma.setting.findUnique({ where: { key: "autoEmails" } });
  const stored = (row?.value ?? null) as LegacyAutoEmailCreds | null;
  if (!stored || (stored.graph?.tenantId === undefined && stored.graph?.clientId === undefined && stored.sql?.user === undefined)) return false;
  const value = await getSetting("autoEmails"); // normalised: plain values moved into encrypted fields
  await prisma.setting.update({ where: { key: "autoEmails" }, data: { value: value as object } });
  return true;
}

/** Fills nested Packaging Configurator settings added after a value was first saved. */
function withPackagingDefaults(s: PackagingSettings): PackagingSettings {
  const d = SETTING_DEFAULTS.packagingConfigurator;
  return {
    engine: { ...d.engine, ...s.engine },
    salsify: { ...d.salsify, ...s.salsify, fields: { ...d.salsify.fields, ...s.salsify?.fields }, casePack: { ...d.salsify.casePack, ...s.salsify?.casePack } },
    sync: { ...d.sync, ...s.sync },
    push: { ...d.push, ...s.push, properties: { ...d.push.properties, ...s.push?.properties } },
  };
}
