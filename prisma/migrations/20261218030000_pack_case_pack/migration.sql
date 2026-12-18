-- Case Pack Program SKUs (<core>-CASE-<qty>): sized from the core SKU
ALTER TABLE "PackProduct" ADD COLUMN     "caseOf" TEXT,
ADD COLUMN     "caseQty" INTEGER,
ADD COLUMN     "caseSource" TEXT;
