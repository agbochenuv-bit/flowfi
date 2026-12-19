import { loadEnabledConfigs, computeConfigKey, type EventSchemaVersion } from './indexer-contract-config.js';
import { prisma } from './prisma.js';

export interface IndexerContractConfig {
  configKey: string;
  contractAddress: string;
  networkPassphrase: string;
  startLedger: number;
  lastLedger: number;
  lastCursor: string | null;
  eventSchemaVersion: EventSchemaVersion;
}

export async function loadEnabledIndexerConfigs(): Promise<IndexerContractConfig[]> {
  const [configs, rows] = await Promise.all([
    loadEnabledConfigs(prisma),
    prisma.indexerContractConfig.findMany({
      where: { enabled: true },
      select: {
        contractAddress: true,
        networkPassphrase: true,
        lastLedger: true,
        lastCursor: true,
      },
    }),
  ]);
  const cursors = new Map(
    rows.map((row) => [
      computeConfigKey(row.contractAddress, row.networkPassphrase),
      { lastLedger: row.lastLedger, lastCursor: row.lastCursor },
    ]),
  );
  return configs.map((config) => {
    const configKey = computeConfigKey(config.contractAddress, config.networkPassphrase);
    const cursor = cursors.get(configKey);
    if (!cursor) {
      throw new Error(`Missing persisted cursor for enabled indexer config ${configKey}`);
    }
    return {
      configKey,
      contractAddress: config.contractAddress,
      networkPassphrase: config.networkPassphrase,
      startLedger: config.startLedger,
      lastLedger: cursor.lastLedger,
      lastCursor: cursor.lastCursor,
      eventSchemaVersion: config.eventSchemaVersion,
    };
  });
}

export async function advanceIndexerConfigCursor(
  configKey: string,
  lastLedger: number,
  lastCursor: string | null,
  ownerId: string,
  fencingToken: number,
): Promise<boolean> {
  if (!Number.isSafeInteger(lastLedger) || lastLedger < 0) {
    throw new Error('lastLedger must be a non-negative integer');
  }
  const rows = await prisma.indexerContractConfig.findMany({
    select: { contractAddress: true, networkPassphrase: true },
  });
  const config = rows.find(
    (row) => computeConfigKey(row.contractAddress, row.networkPassphrase) === configKey,
  );
  if (!config) throw new Error(`Indexer configuration ${configKey} no longer exists`);

  const updated = await prisma.$executeRaw`
    UPDATE "IndexerContractConfig" AS config
    SET "lastLedger" = ${lastLedger},
        "lastCursor" = ${lastCursor},
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE config."contractAddress" = ${config.contractAddress}
      AND config."networkPassphrase" = ${config.networkPassphrase}
      AND config."enabled" = true
      AND EXISTS (
        SELECT 1 FROM "IndexerState" AS state
        WHERE state."id" = 'singleton'
          AND state."leaseOwner" = ${ownerId}
          AND state."leaseToken" = ${fencingToken}
          AND state."leaseExpiresAt" > CURRENT_TIMESTAMP
      )
  `;
  return updated === 1;
}

export async function updateIndexerConfigLatestLedger(
  contractAddress: string,
  networkPassphrase: string,
  latestLedger: number,
  ownerId: string,
  fencingToken: number,
): Promise<boolean> {
  if (!Number.isSafeInteger(latestLedger) || latestLedger < 0) {
    throw new Error('latestLedger must be a non-negative integer');
  }
  const updated = await prisma.$executeRaw`
    UPDATE "IndexerContractConfig" AS config
    SET "latestLedger" = ${latestLedger},
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE config."contractAddress" = ${contractAddress}
      AND config."networkPassphrase" = ${networkPassphrase}
      AND EXISTS (
        SELECT 1 FROM "IndexerState" AS state
        WHERE state."id" = 'singleton'
          AND state."leaseOwner" = ${ownerId}
          AND state."leaseToken" = ${fencingToken}
          AND state."leaseExpiresAt" > CURRENT_TIMESTAMP
      )
  `;
  return updated === 1;
}
