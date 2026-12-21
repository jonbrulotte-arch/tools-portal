-- AlterTable
ALTER TABLE "ShippingPackage" ADD COLUMN     "destZip3" TEXT,
ADD COLUMN     "uspsZone" INTEGER;

-- CreateTable
CREATE TABLE "UspsZoneChart" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "effectiveDate" TIMESTAMP(3),
    "origins" JSONB NOT NULL,
    "uploadedById" TEXT,
    "uploadedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UspsZoneChart_pkey" PRIMARY KEY ("id")
);

