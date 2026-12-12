-- Product ID Sync moves from the Walmart MP Comms Manager into the Shopify Listing Manager and uses its stores.
-- Each ProductIdStore's prefix and mode go onto the Listing Manager store with the same shop domain (one is
-- created, with listing runs off, where there's none); run history, records and the sync cache follow.

-- DropForeignKey
ALTER TABLE "ProductIdChange" DROP CONSTRAINT "ProductIdChange_storeId_fkey";

-- DropForeignKey
ALTER TABLE "ProductIdRun" DROP CONSTRAINT "ProductIdRun_storeId_fkey";

-- DropForeignKey
ALTER TABLE "ProductIdSync" DROP CONSTRAINT "ProductIdSync_storeId_fkey";

-- AlterTable
ALTER TABLE "ListingStore" ADD COLUMN     "idPrefix" TEXT,
ADD COLUMN     "idSyncEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "idSyncMode" "ListingMode" NOT NULL DEFAULT 'PREVIEW';

-- A Product ID Sync store with no Listing Manager store: becomes one, with listing runs off (nothing is published
-- or deleted) and in preview
INSERT INTO "ListingStore" ("id", "name", "shopDomain", "authType", "encAccessToken", "clientId", "encClientSecret", "encCachedToken", "cachedTokenExpiresAt", "apiVersion", "enabled", "mode", "createdAt", "updatedAt")
SELECT p."id", p."name", p."shopDomain", p."authType", p."encAccessToken", p."clientId", p."encClientSecret", p."encCachedToken", p."cachedTokenExpiresAt", p."apiVersion", false, 'PREVIEW', p."createdAt", CURRENT_TIMESTAMP
FROM "ProductIdStore" p
WHERE NOT EXISTS (SELECT 1 FROM "ListingStore" l WHERE l."shopDomain" = p."shopDomain");

-- Each store's prefix, on/off and mode
UPDATE "ListingStore" l
SET "idPrefix" = p."prefix", "idSyncEnabled" = p."enabled", "idSyncMode" = p."mode", "updatedAt" = CURRENT_TIMESTAMP
FROM "ProductIdStore" p
WHERE l."shopDomain" = p."shopDomain";

-- History and the sync cache follow their store
UPDATE "ProductIdRun" r SET "storeId" = l."id" FROM "ProductIdStore" p JOIN "ListingStore" l ON l."shopDomain" = p."shopDomain" WHERE r."storeId" = p."id";
UPDATE "ProductIdChange" c SET "storeId" = l."id" FROM "ProductIdStore" p JOIN "ListingStore" l ON l."shopDomain" = p."shopDomain" WHERE c."storeId" = p."id";
UPDATE "ProductIdSync" y SET "storeId" = l."id" FROM "ProductIdStore" p JOIN "ListingStore" l ON l."shopDomain" = p."shopDomain" WHERE y."storeId" = p."id";

-- Settings: the Listing Manager's Salsify organization and key are used from now on; fill them from Product ID
-- Sync's only where they're blank. Product ID Sync keeps its property and schedule.
INSERT INTO "Setting" ("key", "value", "updatedAt")
SELECT 'shopifyListings', '{}'::jsonb, CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "Setting" WHERE "key" = 'productIdSync')
  AND NOT EXISTS (SELECT 1 FROM "Setting" WHERE "key" = 'shopifyListings');

UPDATE "Setting" l
SET "value" = jsonb_set(
      l."value",
      '{salsify}',
      COALESCE(l."value"->'salsify', '{}'::jsonb)
        || CASE WHEN COALESCE(l."value"->'salsify'->>'orgId', '') = '' AND COALESCE(p."value"->'salsify'->>'orgId', '') <> '' THEN jsonb_build_object('orgId', p."value"->'salsify'->'orgId') ELSE '{}'::jsonb END
        || CASE WHEN COALESCE(l."value"->'salsify'->>'keyUserId', '') = '' AND COALESCE(p."value"->'salsify'->>'keyUserId', '') <> '' THEN jsonb_build_object('keyUserId', p."value"->'salsify'->'keyUserId') ELSE '{}'::jsonb END
    ),
    "updatedAt" = CURRENT_TIMESTAMP
FROM "Setting" p
WHERE l."key" = 'shopifyListings' AND p."key" = 'productIdSync';

UPDATE "Setting"
SET "value" = jsonb_strip_nulls(jsonb_build_object('property', "value"->'salsify'->'property', 'schedule', "value"->'schedule')), "updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'productIdSync';

-- DropTable
DROP TABLE "ProductIdStore";

-- CreateIndex
CREATE UNIQUE INDEX "ListingStore_idPrefix_key" ON "ListingStore"("idPrefix");

-- AddForeignKey
ALTER TABLE "ProductIdRun" ADD CONSTRAINT "ProductIdRun_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "ListingStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductIdChange" ADD CONSTRAINT "ProductIdChange_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "ListingStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductIdSync" ADD CONSTRAINT "ProductIdSync_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "ListingStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;
