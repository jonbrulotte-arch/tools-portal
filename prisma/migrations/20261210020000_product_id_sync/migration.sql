-- CreateEnum
CREATE TYPE "ProductIdChangeStatus" AS ENUM ('PREVIEW', 'DONE', 'FAILED', 'MISSING', 'CONFLICT');

-- CreateTable
CREATE TABLE "ProductIdStore" (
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
    "prefix" TEXT NOT NULL,
    "mode" "ListingMode" NOT NULL DEFAULT 'PREVIEW',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductIdStore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductIdRun" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "status" "ListingRunStatus" NOT NULL DEFAULT 'RUNNING',
    "mode" "ListingMode" NOT NULL,
    "trigger" TEXT NOT NULL,
    "full" BOOLEAN NOT NULL DEFAULT false,
    "startedById" TEXT,
    "startedBy" TEXT,
    "products" INTEGER NOT NULL DEFAULT 0,
    "records" INTEGER NOT NULL DEFAULT 0,
    "written" INTEGER NOT NULL DEFAULT 0,
    "unchanged" INTEGER NOT NULL DEFAULT 0,
    "missing" INTEGER NOT NULL DEFAULT 0,
    "conflicts" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "phase" TEXT,
    "progress" TEXT,
    "stopRequestedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ProductIdRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductIdChange" (
    "id" TEXT NOT NULL,
    "runId" TEXT,
    "storeId" TEXT NOT NULL,
    "record" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "title" TEXT NOT NULL,
    "before" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "after" TEXT,
    "status" "ProductIdChangeStatus" NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductIdChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductIdSync" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "record" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "parentId" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductIdSync_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProductIdStore_shopDomain_key" ON "ProductIdStore"("shopDomain");

-- CreateIndex
CREATE UNIQUE INDEX "ProductIdStore_prefix_key" ON "ProductIdStore"("prefix");

-- CreateIndex
CREATE INDEX "ProductIdRun_storeId_createdAt_idx" ON "ProductIdRun"("storeId", "createdAt");

-- CreateIndex
CREATE INDEX "ProductIdChange_runId_idx" ON "ProductIdChange"("runId");

-- CreateIndex
CREATE INDEX "ProductIdChange_storeId_createdAt_idx" ON "ProductIdChange"("storeId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProductIdSync_storeId_record_key" ON "ProductIdSync"("storeId", "record");

-- AddForeignKey
ALTER TABLE "ProductIdRun" ADD CONSTRAINT "ProductIdRun_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "ProductIdStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductIdChange" ADD CONSTRAINT "ProductIdChange_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ProductIdRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductIdChange" ADD CONSTRAINT "ProductIdChange_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "ProductIdStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductIdSync" ADD CONSTRAINT "ProductIdSync_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "ProductIdStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;

