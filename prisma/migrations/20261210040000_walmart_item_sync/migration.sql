-- CreateEnum
CREATE TYPE "WalmartItemRunStatus" AS ENUM ('WAITING_REPORT', 'RUNNING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "WalmartItemChangeStatus" AS ENUM ('PREVIEW', 'DONE', 'FAILED', 'MISSING');

-- CreateTable
CREATE TABLE "WalmartItemRun" (
    "id" TEXT NOT NULL,
    "status" "WalmartItemRunStatus" NOT NULL DEFAULT 'RUNNING',
    "mode" "ListingMode" NOT NULL,
    "trigger" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "reportRequestId" TEXT,
    "fileName" TEXT,
    "full" BOOLEAN NOT NULL DEFAULT false,
    "startedById" TEXT,
    "startedBy" TEXT,
    "rows" INTEGER NOT NULL DEFAULT 0,
    "changed" INTEGER NOT NULL DEFAULT 0,
    "unchanged" INTEGER NOT NULL DEFAULT 0,
    "missing" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "phase" TEXT,
    "progress" TEXT,
    "stopRequestedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "WalmartItemRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalmartItemChange" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" "WalmartItemChangeStatus" NOT NULL,
    "before" JSONB NOT NULL,
    "after" JSONB NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalmartItemChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalmartItemSync" (
    "sku" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalmartItemSync_pkey" PRIMARY KEY ("sku")
);

-- CreateIndex
CREATE INDEX "WalmartItemRun_createdAt_idx" ON "WalmartItemRun"("createdAt");

-- CreateIndex
CREATE INDEX "WalmartItemChange_runId_status_idx" ON "WalmartItemChange"("runId", "status");

-- AddForeignKey
ALTER TABLE "WalmartItemChange" ADD CONSTRAINT "WalmartItemChange_runId_fkey" FOREIGN KEY ("runId") REFERENCES "WalmartItemRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

