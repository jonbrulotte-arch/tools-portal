-- AlterTable
ALTER TABLE "ProductInventory" ADD COLUMN     "pendingShipments" JSONB NOT NULL DEFAULT '{}';
