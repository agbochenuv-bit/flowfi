ALTER TABLE "Stream"
  ADD COLUMN IF NOT EXISTS "scheduleId" TEXT,
  ADD COLUMN IF NOT EXISTS "scheduleIndex" INTEGER;

ALTER TABLE "IndexerState"
  ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "leaseOwner" TEXT,
  ADD COLUMN IF NOT EXISTS "leaseToken" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "leaseExpiresAt" TIMESTAMP(3);

CREATE TABLE "IndexerContractConfig" (
  "id" TEXT NOT NULL,
  "contractAddress" TEXT NOT NULL,
  "networkPassphrase" TEXT NOT NULL,
  "startLedger" INTEGER NOT NULL DEFAULT 0,
  "lastLedger" INTEGER NOT NULL DEFAULT 0,
  "lastCursor" TEXT,
  "latestLedger" INTEGER,
  "eventSchemaVersion" INTEGER NOT NULL DEFAULT 1,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "IndexerContractConfig_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "IndexerContractConfig_contractAddress_networkPassphrase_key"
    UNIQUE ("contractAddress", "networkPassphrase")
);
CREATE INDEX "IndexerContractConfig_enabled_idx"
  ON "IndexerContractConfig" ("enabled");

ALTER TABLE "StreamEvent"
  ADD COLUMN IF NOT EXISTS "configId" TEXT;
ALTER TABLE "StreamEvent"
  ADD CONSTRAINT "StreamEvent_configId_fkey"
  FOREIGN KEY ("configId") REFERENCES "IndexerContractConfig" ("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "StreamEvent_configId_idx" ON "StreamEvent" ("configId");

CREATE TABLE "ArchiveBatch" (
  "id" TEXT NOT NULL,
  "manifestHash" TEXT NOT NULL,
  "eventCount" INTEGER NOT NULL,
  "fromLedger" INTEGER NOT NULL,
  "toLedger" INTEGER NOT NULL,
  "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "restoredAt" TIMESTAMP(3),
  CONSTRAINT "ArchiveBatch_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ArchiveBatch_range_check" CHECK ("fromLedger" <= "toLedger")
);
CREATE INDEX "ArchiveBatch_fromLedger_toLedger_idx"
  ON "ArchiveBatch" ("fromLedger", "toLedger");
CREATE INDEX "ArchiveBatch_archivedAt_idx" ON "ArchiveBatch" ("archivedAt");

CREATE TABLE "RetentionRangeLock" (
  "id" TEXT NOT NULL,
  "fromLedger" INTEGER NOT NULL,
  "toLedger" INTEGER NOT NULL,
  "scopeType" TEXT NOT NULL,
  "scopeId" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RetentionRangeLock_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RetentionRangeLock_range_check" CHECK ("fromLedger" <= "toLedger"),
  CONSTRAINT "RetentionRangeLock_scope_check"
    CHECK ("scopeType" IN ('REPLAY', 'DISPUTE', 'EXPORT'))
);
CREATE INDEX "RetentionRangeLock_fromLedger_toLedger_idx"
  ON "RetentionRangeLock" ("fromLedger", "toLedger");
CREATE INDEX "RetentionRangeLock_expiresAt_idx"
  ON "RetentionRangeLock" ("expiresAt");

CREATE TABLE "StreamEventIdentity" (
  "id" TEXT NOT NULL,
  "transactionHash" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "ledgerSequence" INTEGER NOT NULL,
  CONSTRAINT "StreamEventIdentity_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StreamEventIdentity_transactionHash_eventType_key"
    UNIQUE ("transactionHash", "eventType")
);

CREATE OR REPLACE FUNCTION reserve_stream_event_identity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "StreamEventIdentity"
    WHERE "id" = NEW."id"
      AND (
        "transactionHash" <> NEW."transactionHash"
        OR "eventType" <> NEW."eventType"
        OR "ledgerSequence" <> NEW."ledgerSequence"
      )
  ) THEN
    RAISE EXCEPTION 'Stream event identity conflict' USING ERRCODE = '23505';
  END IF;

  INSERT INTO "StreamEventIdentity" ("id", "transactionHash", "eventType", "ledgerSequence")
  VALUES (NEW."id", NEW."transactionHash", NEW."eventType", NEW."ledgerSequence")
  ON CONFLICT DO NOTHING;

  IF TG_TABLE_NAME = 'StreamEvent'
    AND NOT EXISTS (
      SELECT 1
      FROM "StreamEventIdentity"
      WHERE "id" = NEW."id"
        AND "transactionHash" = NEW."transactionHash"
        AND "eventType" = NEW."eventType"
        AND "ledgerSequence" = NEW."ledgerSequence"
    )
    AND EXISTS (
      SELECT 1
      FROM "StreamEvent"
      WHERE "transactionHash" = NEW."transactionHash"
        AND "eventType" = NEW."eventType"
    ) THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM "StreamEventIdentity"
    WHERE "id" = NEW."id"
      AND "transactionHash" = NEW."transactionHash"
      AND "eventType" = NEW."eventType"
      AND "ledgerSequence" = NEW."ledgerSequence"
  ) THEN
    RAISE EXCEPTION 'Stream event identity conflict' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "StreamEvent_identity_guard"
  BEFORE INSERT ON "StreamEvent"
  FOR EACH ROW EXECUTE FUNCTION reserve_stream_event_identity();

INSERT INTO "StreamEventIdentity" ("id", "transactionHash", "eventType", "ledgerSequence")
SELECT "id", "transactionHash", "eventType", "ledgerSequence"
FROM "StreamEvent"
ON CONFLICT DO NOTHING;

CREATE TABLE "StreamEventArchive" (
  "id" TEXT NOT NULL,
  "archiveBatchId" TEXT NOT NULL,
  "streamId" BIGINT NOT NULL,
  "eventType" TEXT NOT NULL,
  "amount" TEXT,
  "transactionHash" TEXT NOT NULL,
  "ledgerSequence" INTEGER NOT NULL,
  "timestamp" BIGINT NOT NULL,
  "metadata" TEXT,
  "configId" TEXT,
  "isReverted" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StreamEventArchive_pkey" PRIMARY KEY ("id", "ledgerSequence"),
  CONSTRAINT "StreamEventArchive_archiveBatchId_fkey"
    FOREIGN KEY ("archiveBatchId") REFERENCES "ArchiveBatch" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StreamEventArchive_streamId_fkey"
    FOREIGN KEY ("streamId") REFERENCES "Stream" ("streamId")
    ON DELETE RESTRICT ON UPDATE CASCADE
) PARTITION BY RANGE ("ledgerSequence");

CREATE TABLE "StreamEventArchive_0_1000000"
  PARTITION OF "StreamEventArchive"
  FOR VALUES FROM (0) TO (1000000);
CREATE TABLE "StreamEventArchive_default"
  PARTITION OF "StreamEventArchive" DEFAULT;

CREATE INDEX "StreamEventArchive_batch_ledger_id_idx"
  ON "StreamEventArchive" ("archiveBatchId", "ledgerSequence", "id");
CREATE INDEX "StreamEventArchive_stream_ledger_idx"
  ON "StreamEventArchive" ("streamId", "ledgerSequence");
CREATE INDEX "StreamEventArchive_isReverted_ledgerSequence_idx"
  ON "StreamEventArchive" ("isReverted", "ledgerSequence");

CREATE TRIGGER "StreamEventArchive_identity_guard"
  BEFORE INSERT ON "StreamEventArchive"
  FOR EACH ROW EXECUTE FUNCTION reserve_stream_event_identity();

CREATE OR REPLACE FUNCTION release_stream_event_identity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "StreamEventArchive"
    WHERE "id" = OLD."id"
      AND "transactionHash" = OLD."transactionHash"
      AND "eventType" = OLD."eventType"
      AND "isReverted" = false
  ) THEN
    DELETE FROM "StreamEventIdentity"
    WHERE "id" = OLD."id"
      AND "transactionHash" = OLD."transactionHash"
      AND "eventType" = OLD."eventType";
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER "StreamEvent_identity_release"
  AFTER DELETE ON "StreamEvent"
  FOR EACH ROW EXECUTE FUNCTION release_stream_event_identity();

CREATE OR REPLACE PROCEDURE create_stream_event_archive_partition(
  partition_from INTEGER,
  partition_to INTEGER
)
LANGUAGE plpgsql
AS $$
DECLARE
  partition_name TEXT;
BEGIN
  IF partition_from < 0
    OR partition_to - partition_from <> 1000000
    OR partition_from % 1000000 <> 0 THEN
    RAISE EXCEPTION 'Archive partitions must be aligned 1,000,000-ledger ranges';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "StreamEventArchive"
    WHERE "ledgerSequence" >= partition_from
      AND "ledgerSequence" < partition_to
  ) THEN
    RAISE EXCEPTION 'Archive rows already occupy the requested range; migrate them before attaching a partition';
  END IF;

  partition_name := format('StreamEventArchive_%s_%s', partition_from, partition_to);
  EXECUTE format(
    'CREATE TABLE %I PARTITION OF "StreamEventArchive" FOR VALUES FROM (%s) TO (%s)',
    partition_name,
    partition_from,
    partition_to
  );
END;
$$;
