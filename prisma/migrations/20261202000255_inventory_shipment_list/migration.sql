-- AlterTable
ALTER TABLE "ProductInventory" ADD COLUMN     "shipmentList" JSONB NOT NULL DEFAULT '[]';
