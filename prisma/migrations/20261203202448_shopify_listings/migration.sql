-- CreateEnum
CREATE TYPE "ListingMode" AS ENUM ('PREVIEW', 'LIVE');

-- CreateEnum
CREATE TYPE "ListingRunStatus" AS ENUM ('RUNNING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "ListingAction" AS ENUM ('PUBLISH', 'DELETE');

-- CreateEnum
CREATE TYPE "ListingChangeStatus" AS ENUM ('DONE', 'PREVIEW', 'FAILED', 'HELD_CAP', 'SKIPPED_EXCLUDED');

-- CreateTable
CREATE TABLE "ListingStore" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "authType" "ShopifyAuthType" NOT NULL,
    "encAccessToken" TEXT,
    "clientId" TEXT,
    "encClientSecret" TEXT,
    "encCachedToken" TEXT,
    "cachedTokenExpiresAt" TIMESTAMP(3),
    "apiVersion" TEXT NOT NULL DEFAULT '2026-10',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "mode" "ListingMode" NOT NULL DEFAULT 'PREVIEW',
    "channelIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "channelNames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "maxDeletesPerRun" INTEGER NOT NULL DEFAULT 25,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ListingStore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListingRun" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "status" "ListingRunStatus" NOT NULL DEFAULT 'RUNNING',
    "mode" "ListingMode" NOT NULL,
    "trigger" TEXT NOT NULL,
    "startedById" TEXT,
    "startedBy" TEXT,
    "scanned" INTEGER NOT NULL DEFAULT 0,
    "published" INTEGER NOT NULL DEFAULT 0,
    "deleted" INTEGER NOT NULL DEFAULT 0,
    "held" INTEGER NOT NULL DEFAULT 0,
    "excluded" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ListingRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListingChange" (
    "id" TEXT NOT NULL,
    "runId" TEXT,
    "storeId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "skus" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "action" "ListingAction" NOT NULL,
    "status" "ListingChangeStatus" NOT NULL,
    "detail" TEXT,
    "error" TEXT,
    "snapshot" JSONB,
    "actorEmail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ListingChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListingExclusion" (
    "id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "note" TEXT,
    "addedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ListingExclusion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ListingStore_shopDomain_key" ON "ListingStore"("shopDomain");

-- CreateIndex
CREATE INDEX "ListingRun_storeId_createdAt_idx" ON "ListingRun"("storeId", "createdAt");

-- CreateIndex
CREATE INDEX "ListingChange_storeId_createdAt_idx" ON "ListingChange"("storeId", "createdAt");

-- CreateIndex
CREATE INDEX "ListingChange_runId_idx" ON "ListingChange"("runId");

-- CreateIndex
CREATE INDEX "ListingChange_status_idx" ON "ListingChange"("status");

-- CreateIndex
CREATE UNIQUE INDEX "ListingExclusion_sku_key" ON "ListingExclusion"("sku");

-- AddForeignKey
ALTER TABLE "ListingRun" ADD CONSTRAINT "ListingRun_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "ListingStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingChange" ADD CONSTRAINT "ListingChange_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ListingRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingChange" ADD CONSTRAINT "ListingChange_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "ListingStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;
