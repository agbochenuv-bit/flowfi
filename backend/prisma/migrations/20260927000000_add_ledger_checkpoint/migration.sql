-- CreateTable
CREATE TABLE "LedgerCheckpoint" (
    "ledgerSequence" INTEGER NOT NULL,
    "ledgerHash" TEXT NOT NULL,
    "parentHash" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "eventsCount" INTEGER NOT NULL,
    "stateRootHash" TEXT,
    "isReverted" BOOLEAN NOT NULL DEFAULT false,
    "providerId" TEXT,
    "requestRangeStart" INTEGER,
    "requestRangeEnd" INTEGER,
    "pageToken" TEXT,
    "responseDigest" TEXT,
    "observedLedgerTip" INTEGER,

    CONSTRAINT "LedgerCheckpoint_pkey" PRIMARY KEY ("ledgerSequence")
);

-- CreateIndex
CREATE INDEX "LedgerCheckpoint_processedAt_idx" ON "LedgerCheckpoint"("processedAt");

-- CreateIndex
CREATE INDEX "LedgerCheckpoint_providerId_idx" ON "LedgerCheckpoint"("providerId");

-- CreateTable
CREATE TABLE "LedgerCheckpointProvenance" (
    "id" SERIAL NOT NULL,
    "ledgerSequence" INTEGER NOT NULL,
    "providerId" TEXT NOT NULL,
    "requestRangeStart" INTEGER NOT NULL,
    "requestRangeEnd" INTEGER NOT NULL,
    "pageToken" TEXT,
    "responseDigest" TEXT NOT NULL,
    "observedLedgerTip" INTEGER NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerCheckpointProvenance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LedgerCheckpointProvenance_ledgerSequence_idx" ON "LedgerCheckpointProvenance"("ledgerSequence");

-- CreateIndex
CREATE INDEX "LedgerCheckpointProvenance_providerId_idx" ON "LedgerCheckpointProvenance"("providerId");

-- AddForeignKey
ALTER TABLE "LedgerCheckpointProvenance" ADD CONSTRAINT "LedgerCheckpointProvenance_ledgerSequence_fkey" FOREIGN KEY ("ledgerSequence") REFERENCES "LedgerCheckpoint"("ledgerSequence") ON DELETE CASCADE ON UPDATE CASCADE;
