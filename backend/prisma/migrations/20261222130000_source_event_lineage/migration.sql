-- Source-event lineage for exported accounting journal lines (issue #403).
-- Additive expand step only: creates a new table, never alters or drops an
-- existing column. Existing exports remain readable while the lineage table
-- is backfilled; consumers may adopt the new fields at their own pace.
CREATE TABLE IF NOT EXISTS "AccountingJournalLineage" (
  "id" TEXT NOT NULL,
  "journalLineId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "transactionHash" TEXT NOT NULL,
  "ledgerSequence" INTEGER NOT NULL,
  "network" TEXT NOT NULL,
  "mappingRuleVersion" TEXT NOT NULL,
  "streamId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "amountBaseUnits" TEXT NOT NULL,
  "isReversal" BOOLEAN NOT NULL DEFAULT false,
  "reversesEventId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AccountingJournalLineage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AccountingJournalLineage_journalLineId_key" UNIQUE ("journalLineId"),
  CONSTRAINT "AccountingJournalLineage_network_eventId_mappingRuleVersion_key"
    UNIQUE ("network", "eventId", "mappingRuleVersion")
);

CREATE INDEX IF NOT EXISTS "AccountingJournalLineage_tx_ledger_idx"
  ON "AccountingJournalLineage" ("transactionHash", "ledgerSequence");
CREATE INDEX IF NOT EXISTS "AccountingJournalLineage_stream_ledger_idx"
  ON "AccountingJournalLineage" ("streamId", "ledgerSequence");
CREATE INDEX IF NOT EXISTS "AccountingJournalLineage_createdAt_idx"
  ON "AccountingJournalLineage" ("createdAt");
