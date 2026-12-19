import { prisma } from './prisma.js';

export interface IndexerLease {
  ownerId: string;
  fencingToken: number;
  expiresAt: Date;
}

export async function acquireIndexerLease(
  ownerId: string,
  ttlMs: number,
): Promise<IndexerLease | null> {
  if (!ownerId.trim()) throw new Error('ownerId is required');
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1) {
    throw new Error('ttlMs must be a positive integer');
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);
  return prisma.$transaction(async (tx) => {
    const updated = await tx.$queryRaw<Array<{ leaseToken: number; leaseExpiresAt: Date }>>`
      UPDATE "IndexerState"
      SET "leaseOwner" = ${ownerId},
          "leaseToken" = "leaseToken" + 1,
          "leaseExpiresAt" = ${expiresAt}
      WHERE "id" = 'singleton'
        AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= ${now})
      RETURNING "leaseToken", "leaseExpiresAt"
    `;
    if (updated[0]) {
      return {
        ownerId,
        fencingToken: updated[0].leaseToken,
        expiresAt: updated[0].leaseExpiresAt,
      };
    }

    const created = await tx.$queryRaw<Array<{ leaseToken: number; leaseExpiresAt: Date }>>`
      INSERT INTO "IndexerState"
        ("id", "lastLedger", "lastCursor", "version", "leaseOwner",
         "leaseToken", "leaseExpiresAt", "updatedAt")
      VALUES ('singleton', 0, NULL, 0, ${ownerId}, 1, ${expiresAt}, ${now})
      ON CONFLICT ("id") DO NOTHING
      RETURNING "leaseToken", "leaseExpiresAt"
    `;
    if (created[0]) {
      return {
        ownerId,
        fencingToken: created[0].leaseToken,
        expiresAt: created[0].leaseExpiresAt,
      };
    }
    return null;
  });
}

export async function renewIndexerLease(
  ownerId: string,
  ttlMs: number,
  fencingToken: number | null,
): Promise<boolean> {
  if (fencingToken === null) return false;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1) {
    throw new Error('ttlMs must be a positive integer');
  }
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);
  const updated = await prisma.$executeRaw`
    UPDATE "IndexerState"
    SET "leaseExpiresAt" = ${expiresAt}
    WHERE "id" = 'singleton'
      AND "leaseOwner" = ${ownerId}
      AND "leaseToken" = ${fencingToken}
      AND "leaseExpiresAt" > ${now}
  `;
  return updated === 1;
}

export async function releaseIndexerLease(
  ownerId: string,
  fencingToken: number | null,
): Promise<boolean> {
  if (fencingToken === null) return false;
  const updated = await prisma.$executeRaw`
    UPDATE "IndexerState"
    SET "leaseOwner" = NULL, "leaseExpiresAt" = NULL
    WHERE "id" = 'singleton'
      AND "leaseOwner" = ${ownerId}
      AND "leaseToken" = ${fencingToken}
  `;
  return updated === 1;
}

export async function isLeaseHeld(
  ownerId: string,
  fencingToken: number,
): Promise<boolean> {
  const now = new Date();
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "IndexerState"
    WHERE "id" = 'singleton'
      AND "leaseOwner" = ${ownerId}
      AND "leaseToken" = ${fencingToken}
      AND "leaseExpiresAt" > ${now}
  `;
  return rows.length === 1;
}

export async function getHeldFencingToken(ownerId: string): Promise<number | null> {
  const now = new Date();
  const rows = await prisma.$queryRaw<Array<{ leaseToken: number }>>`
    SELECT "leaseToken" FROM "IndexerState"
    WHERE "id" = 'singleton'
      AND "leaseOwner" = ${ownerId}
      AND "leaseExpiresAt" > ${now}
  `;
  return rows[0]?.leaseToken ?? null;
}
