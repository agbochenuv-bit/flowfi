-- Persist reproducible journal-vs-ledger reconciliation results at a fixed checkpoint boundary.
CREATE TABLE IF NOT EXISTS "JournalReconciliation" (
  "id" TEXT NOT NULL,
  "network" TEXT NOT NULL,
  "contractId" TEXT NOT NULL,
  "checkpointLedgerSequence" INTEGER NOT NULL,
  "checkpointLedgerHash" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "postedPrincipalBaseUnits" TEXT NOT NULL,
  "postedFeesBaseUnits" TEXT NOT NULL,
  "postedRefundsBaseUnits" TEXT NOT NULL,
  "ledgerPrincipalBaseUnits" TEXT NOT NULL,
  "ledgerFeesBaseUnits" TEXT NOT NULL,
  "ledgerRefundsBaseUnits" TEXT NOT NULL,
  "unexplainedVarianceBaseUnits" TEXT NOT NULL,
  "varianceCount" INTEGER NOT NULL,
  "resultHash" TEXT NOT NULL,
  "resultJson" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "JournalReconciliation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "JournalReconciliation_network_contractId_checkpointLedgerSequence_idx"
  ON "JournalReconciliation" ("network", "contractId", "checkpointLedgerSequence");
CREATE INDEX IF NOT EXISTS "JournalReconciliation_createdAt_idx"
  ON "JournalReconciliation" ("createdAt");
