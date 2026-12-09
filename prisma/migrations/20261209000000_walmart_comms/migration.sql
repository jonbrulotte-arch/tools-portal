-- CreateTable
CREATE TABLE "WalmartEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "title" TEXT NOT NULL,
    "po" TEXT,
    "customerOrderId" TEXT,
    "returnOrderId" TEXT,
    "sku" TEXT,
    "data" JSONB,
    "delivery" TEXT NOT NULL,
    "notifiedAt" TIMESTAMP(3),
    "notifyError" TEXT,
    "sentTo" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalmartEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalmartItemState" (
    "sku" TEXT NOT NULL,
    "productName" TEXT,
    "unpublished" BOOLEAN NOT NULL DEFAULT false,
    "unpublishedReasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "outOfStock" BOOLEAN NOT NULL DEFAULT false,
    "lowBuyBox" BOOLEAN NOT NULL DEFAULT false,
    "buyBoxWinRate" DOUBLE PRECISION,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalmartItemState_pkey" PRIMARY KEY ("sku")
);

-- CreateTable
CREATE TABLE "WalmartCheck" (
    "source" TEXT NOT NULL,
    "lastCheckedAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastError" TEXT,
    "failingSince" TIMESTAMP(3),
    "failureAlertedAt" TIMESTAMP(3),
    "baselineDone" BOOLEAN NOT NULL DEFAULT false,
    "state" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalmartCheck_pkey" PRIMARY KEY ("source")
);

-- CreateIndex
CREATE UNIQUE INDEX "WalmartEvent_dedupeKey_key" ON "WalmartEvent"("dedupeKey");

-- CreateIndex
CREATE INDEX "WalmartEvent_type_createdAt_idx" ON "WalmartEvent"("type", "createdAt");

-- CreateIndex
CREATE INDEX "WalmartEvent_createdAt_idx" ON "WalmartEvent"("createdAt");

-- CreateIndex
CREATE INDEX "WalmartEvent_delivery_notifiedAt_idx" ON "WalmartEvent"("delivery", "notifiedAt");

-- CreateIndex
CREATE INDEX "WalmartEvent_po_idx" ON "WalmartEvent"("po");

-- CreateIndex
CREATE INDEX "WalmartEvent_sku_idx" ON "WalmartEvent"("sku");

