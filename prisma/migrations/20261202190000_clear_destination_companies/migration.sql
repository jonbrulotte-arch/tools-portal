-- Destination companies are now kept only for channels ticked as business in Settings (none at first):
-- clear the ones stored before, some of which were people's names. Re-importing a report refills the business ones.
UPDATE "ShippingPackage" SET "destCompany" = NULL WHERE "destCompany" IS NOT NULL;
