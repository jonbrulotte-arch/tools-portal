-- AlterTable
ALTER TABLE "UspsZoneChart" ADD COLUMN     "refreshResult" JSONB,
ADD COLUMN     "refreshedAt" TIMESTAMP(3);

