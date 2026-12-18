CREATE TABLE IF NOT EXISTS "indexer_contract_config" (
  "id" TEXT NOT NULL,
  "config_key" TEXT NOT NULL,
  "network" TEXT NOT NULL,
  "network_passphrase" TEXT NOT NULL,
  "contract_address" TEXT NOT NULL,
  "label" TEXT,
  "start_ledger" INTEGER NOT NULL DEFAULT 0,
  "last_ledger" INTEGER NOT NULL DEFAULT 0,
  "last_cursor" TEXT,
  "event_schema_version" INTEGER NOT NULL DEFAULT 1,
  "event_schema_ranges" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "lease_token" INTEGER NOT NULL DEFAULT 0,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "indexer_contract_config_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "indexer_contract_config"
  ADD COLUMN IF NOT EXISTS "event_schema_ranges" JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS "indexer_contract_config_config_key_key"
  ON "indexer_contract_config"("config_key");
CREATE UNIQUE INDEX IF NOT EXISTS "indexer_contract_config_contract_address_network_passphrase_key"
  ON "indexer_contract_config"("contract_address", "network_passphrase");
CREATE INDEX IF NOT EXISTS "indexer_contract_config_contract_address_network_passphrase_idx"
  ON "indexer_contract_config"("contract_address", "network_passphrase");
CREATE INDEX IF NOT EXISTS "indexer_contract_config_enabled_idx"
  ON "indexer_contract_config"("enabled");

ALTER TABLE "StreamEvent"
  ADD COLUMN IF NOT EXISTS "configId" TEXT;

ALTER TABLE "StreamEvent"
  ADD COLUMN IF NOT EXISTS "eventSchemaVersion" INTEGER NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'StreamEvent_configId_fkey'
      AND conrelid = '"StreamEvent"'::regclass
  ) THEN
    ALTER TABLE "StreamEvent"
      ADD CONSTRAINT "StreamEvent_configId_fkey"
      FOREIGN KEY ("configId") REFERENCES "indexer_contract_config"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "StreamEvent_configId_idx" ON "StreamEvent"("configId");
