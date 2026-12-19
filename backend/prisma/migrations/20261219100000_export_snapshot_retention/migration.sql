CREATE TABLE "ExportJob" (
  "id" TEXT NOT NULL,
  "ownerPublicKey" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "format" TEXT NOT NULL,
  "options" JSONB NOT NULL,
  "snapshotMaxCreatedAt" TIMESTAMP(3) NOT NULL,
  "snapshotMaxId" TEXT NOT NULL,
  "cursorCreatedAt" TIMESTAMP(3),
  "cursorId" TEXT,
  "rowCount" INTEGER NOT NULL DEFAULT 0,
  "artifact" TEXT,
  "error" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ExportJob_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ExportJob_ownerPublicKey_createdAt_idx"
  ON "ExportJob" ("ownerPublicKey", "createdAt");
CREATE INDEX "ExportJob_status_expiresAt_idx"
  ON "ExportJob" ("status", "expiresAt");
