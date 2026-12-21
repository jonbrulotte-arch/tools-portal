-- AlterTable
ALTER TABLE "ShippingPackage" ADD COLUMN "orderRef" TEXT,
ADD COLUMN "warranty" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ShippingOrderItem" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "orderRef" TEXT NOT NULL,
    "partNumber" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'report',

    CONSTRAINT "ShippingOrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShippingPackage_reportId_orderRef_idx" ON "ShippingPackage"("reportId", "orderRef");

-- CreateIndex
CREATE INDEX "ShippingPackage_tracking_idx" ON "ShippingPackage"("tracking");

-- CreateIndex
CREATE INDEX "ShippingOrderItem_partNumber_idx" ON "ShippingOrderItem"("partNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ShippingOrderItem_reportId_orderRef_partNumber_key" ON "ShippingOrderItem"("reportId", "orderRef", "partNumber");

-- AddForeignKey
ALTER TABLE "ShippingOrderItem" ADD CONSTRAINT "ShippingOrderItem_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "ShippingReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
