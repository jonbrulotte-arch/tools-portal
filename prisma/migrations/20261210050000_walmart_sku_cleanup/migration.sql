-- CreateEnum
CREATE TYPE "WalmartCleanupMode" AS ENUM ('REVIEW', 'LIVE');

-- CreateEnum
CREATE TYPE "WalmartCleanupItemStatus" AS ENUM ('FOUND', 'RETIRING', 'RETIRED', 'FAILED', 'SKIPPED', 'PENDING', 'MISSING');

-- CreateTable
CREATE TABLE "WalmartCleanupRun" (
    "id" TEXT NOT NULL,
    "status" "WalmartItemRunStatus" NOT NULL DEFAULT 'RUNNING',
    "mode" "WalmartCleanupMode" NOT NULL,
    "trigger" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "reportRequestId" TEXT,
    "fileName" TEXT,
    "startedById" TEXT,
    "startedBy" TEXT,
    "active" INTEGER NOT NULL DEFAULT 0,
    "checked" INTEGER NOT NULL DEFAULT 0,
    "found" INTEGER NOT NULL DEFAULT 0,
    "retired" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "missing" INTEGER NOT NULL DEFAULT 0,
    "pending" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "phase" TEXT,
    "progress" TEXT,
    "stopRequestedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "WalmartCleanupRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalmartCleanupItem" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "publishStatus" TEXT NOT NULL,
    "salsifyStatus" TEXT,
    "status" "WalmartCleanupItemStatus" NOT NULL,
    "detail" TEXT,
    "retiredAt" TIMESTAMP(3),
    "retiredBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalmartCleanupItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WalmartCleanupRun_createdAt_idx" ON "WalmartCleanupRun"("createdAt");

-- CreateIndex
CREATE INDEX "WalmartCleanupItem_runId_status_idx" ON "WalmartCleanupItem"("runId", "status");

-- CreateIndex
CREATE INDEX "WalmartCleanupItem_sku_status_idx" ON "WalmartCleanupItem"("sku", "status");

-- AddForeignKey
ALTER TABLE "WalmartCleanupItem" ADD CONSTRAINT "WalmartCleanupItem_runId_fkey" FOREIGN KEY ("runId") REFERENCES "WalmartCleanupRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

