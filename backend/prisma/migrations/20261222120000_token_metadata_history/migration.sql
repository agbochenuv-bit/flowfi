-- Token metadata observation history and historical valuation flags (issue #412).
-- Additive expand step only: no existing table or column is altered or removed.
-- Observation records are immutable; flagged periods preserve the conversion
-- snapshot that was originally used and never rewrite historical base units.
CREATE TABLE IF NOT EXISTS "TokenMetadataObservation" (
  "id" TEXT NOT NULL,
  "symbol" TEXT NOT NULL,
  "network" TEXT NOT NULL,
  "issuer" TEXT,
  "decimals" INTEGER,
  "verificationStatus" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "trustLevel" TEXT NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "stale" BOOLEAN NOT NULL DEFAULT false,
  "staleReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TokenMetadataObservation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "TokenMetadataObservation_symbol_network_observedAt_idx"
  ON "TokenMetadataObservation" ("symbol", "network", "observedAt");
CREATE INDEX IF NOT EXISTS "TokenMetadataObservation_observedAt_idx"
  ON "TokenMetadataObservation" ("observedAt");

CREATE TABLE IF NOT EXISTS "HistoricalValuationConversion" (
  "id" TEXT NOT NULL,
  "periodKey" TEXT NOT NULL,
  "periodStart" TIMESTAMP(3) NOT NULL,
  "periodEnd" TIMESTAMP(3) NOT NULL,
  "symbol" TEXT NOT NULL,
  "network" TEXT NOT NULL,
  "amountBaseUnits" TEXT NOT NULL,
  "displayAmount" TEXT,
  "fiatValue" TEXT,
  "fiatCurrency" TEXT,
  "priceObservation" JSONB,
  "observationId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "HistoricalValuationConversion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HistoricalValuationConversion_periodKey_key" UNIQUE ("periodKey")
);

CREATE INDEX IF NOT EXISTS "HistoricalValuationConversion_periodStart_periodEnd_idx"
  ON "HistoricalValuationConversion" ("periodStart", "periodEnd");
CREATE INDEX IF NOT EXISTS "HistoricalValuationConversion_symbol_network_periodStart_idx"
  ON "HistoricalValuationConversion" ("symbol", "network", "periodStart");

CREATE TABLE IF NOT EXISTS "HistoricalValuationFlag" (
  "id" TEXT NOT NULL,
  "conversionId" TEXT NOT NULL,
  "periodKey" TEXT NOT NULL,
  "symbol" TEXT NOT NULL,
  "network" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "amountBaseUnits" TEXT NOT NULL,
  "observationId" TEXT NOT NULL,
  "previousObservationId" TEXT,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "detail" TEXT NOT NULL,
  "resolutionStatus" TEXT NOT NULL DEFAULT 'flagged',
  "approvedBy" TEXT,
  "note" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "HistoricalValuationFlag_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HistoricalValuationFlag_conversionId_fkey"
    FOREIGN KEY ("conversionId") REFERENCES "HistoricalValuationConversion" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "HistoricalValuationFlag_code_resolutionStatus_idx"
  ON "HistoricalValuationFlag" ("code", "resolutionStatus");
CREATE INDEX IF NOT EXISTS "HistoricalValuationFlag_periodKey_resolutionStatus_idx"
  ON "HistoricalValuationFlag" ("periodKey", "resolutionStatus");
