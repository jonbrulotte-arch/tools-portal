-- Shopify Listing Manager: active products priced $0.00 are moved to Draft.
ALTER TYPE "ListingAction" ADD VALUE 'DRAFT';
ALTER TYPE "ListingChangeStatus" ADD VALUE 'ZERO_PRICE';
ALTER TABLE "ListingRun" ADD COLUMN "drafted" INTEGER NOT NULL DEFAULT 0;
