-- CreateEnum
CREATE TYPE "SalsifyTaskRunStatus" AS ENUM ('RUNNING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "TranslationReason" AS ENUM ('MISSING', 'ENGLISH_CHANGED');

-- CreateEnum
CREATE TYPE "TranslationChangeStatus" AS ENUM ('DONE', 'FAILED');

-- CreateTable
CREATE TABLE "SalsifyTaskRun" (
    "id" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "status" "SalsifyTaskRunStatus" NOT NULL DEFAULT 'RUNNING',
    "trigger" TEXT NOT NULL,
    "startedById" TEXT,
    "startedBy" TEXT,
    "scanned" INTEGER NOT NULL DEFAULT 0,
    "productsUpdated" INTEGER NOT NULL DEFAULT 0,
    "translated" INTEGER NOT NULL DEFAULT 0,
    "baselined" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "phase" TEXT,
    "progress" TEXT,
    "stopRequestedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "SalsifyTaskRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalsifyTranslationChange" (
    "id" TEXT NOT NULL,
    "runId" TEXT,
    "productId" TEXT NOT NULL,
    "property" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "reason" "TranslationReason" NOT NULL,
    "source" JSONB NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "status" "TranslationChangeStatus" NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SalsifyTranslationChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalsifyTranslationState" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "property" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SalsifyTranslationState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SalsifyTaskRun_task_createdAt_idx" ON "SalsifyTaskRun"("task", "createdAt");

-- CreateIndex
CREATE INDEX "SalsifyTranslationChange_runId_idx" ON "SalsifyTranslationChange"("runId");

-- CreateIndex
CREATE INDEX "SalsifyTranslationChange_productId_idx" ON "SalsifyTranslationChange"("productId");

-- CreateIndex
CREATE INDEX "SalsifyTranslationChange_createdAt_idx" ON "SalsifyTranslationChange"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SalsifyTranslationState_productId_property_locale_key" ON "SalsifyTranslationState"("productId", "property", "locale");

-- AddForeignKey
ALTER TABLE "SalsifyTranslationChange" ADD CONSTRAINT "SalsifyTranslationChange_runId_fkey" FOREIGN KEY ("runId") REFERENCES "SalsifyTaskRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

