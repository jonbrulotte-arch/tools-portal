-- AlterTable
ALTER TABLE "ListingRun" ADD COLUMN     "phase" TEXT,
ADD COLUMN     "progress" TEXT,
ADD COLUMN     "stopRequestedBy" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
