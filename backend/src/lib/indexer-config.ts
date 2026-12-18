import { prisma } from './prisma.js';
import {
  ContractConfigError,
  normalizeEventSchemaRanges,
  type EventSchemaRange,
  type EventSchemaVersion,
  validateContractConfig,
} from './indexer-contract-config.js';
import logger from '../logger.js';

export interface IndexerContractConfig {
  configKey: string;
  configId: string;
  contractAddress: string;
  network: string;
  networkPassphrase: string;
  startLedger: number;
  lastLedger: number;
  lastCursor: string | null;
  eventSchemaVersion: EventSchemaVersion;
  eventSchemaRanges: EventSchemaRange[];
}

export async function loadEnabledIndexerConfigs(): Promise<IndexerContractConfig[]> {
  const rows = await prisma.indexerContractConfig.findMany({
    where: { enabled: true },
    orderBy: [{ networkPassphrase: 'asc' }, { contractAddress: 'asc' }],
  });

  const configs: IndexerContractConfig[] = [];
  for (const row of rows) {
    try {
      const eventSchemaVersion = row.eventSchemaVersion as EventSchemaVersion;
      const eventSchemaRanges = normalizeEventSchemaRanges(
        row.eventSchemaRanges,
        row.startLedger,
        eventSchemaVersion,
      );
      validateContractConfig({
        contractAddress: row.contractAddress,
        networkPassphrase: row.networkPassphrase,
        startLedger: row.startLedger,
        eventSchemaVersion,
        eventSchemaRanges,
        enabled: row.enabled,
      });
      configs.push({
        configKey: row.configKey,
        configId: row.id,
        contractAddress: row.contractAddress,
        network: row.network,
        networkPassphrase: row.networkPassphrase,
        startLedger: row.startLedger,
        lastLedger: row.lastLedger,
        lastCursor: row.lastCursor,
        eventSchemaVersion,
        eventSchemaRanges,
      });
    } catch (error) {
      if (!(error instanceof ContractConfigError)) throw error;
      logger.warn(
        `[IndexerConfig] Skipping invalid contract indexer config ${row.configKey}: ${error.message}`,
      );
    }
  }
  return configs;
}

export async function advanceIndexerConfigCursor(
  configKey: string,
  lastLedger: number,
  lastCursor: string | null,
): Promise<void> {
  await prisma.indexerContractConfig.update({
    where: { configKey },
    data: { lastLedger, lastCursor },
  });
}
