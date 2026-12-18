import type { Prisma, PrismaClient } from '../generated/prisma/index.js';

/**
 * Supported event schema versions for per-contract indexing configuration.
 * Bump this list when the shape of indexed events changes in a breaking way.
 */
export const SUPPORTED_EVENT_SCHEMA_VERSIONS = [1, 2] as const;
export type EventSchemaVersion = (typeof SUPPORTED_EVENT_SCHEMA_VERSIONS)[number];

export interface EventSchemaRange {
  fromLedger: number;
  toLedger: number | null;
  eventSchemaVersion: EventSchemaVersion;
}

export interface ContractIndexerConfigInput {
  network: string;
  networkPassphrase: string;
  contractAddress: string;
  label?: string;
  enabled?: boolean;
  startLedger?: number;
  eventSchemaVersion?: EventSchemaVersion;
  eventSchemaRanges?: EventSchemaRange[];
}

export interface ContractIndexerValidationError {
  field: string;
  message: string;
}

export function buildContractConfigKey(
  input: Pick<ContractIndexerConfigInput, 'contractAddress' | 'networkPassphrase'>,
): string {
  return computeConfigKey(input.contractAddress, input.networkPassphrase);
}

/**
 * Ranges must partition every ledger from `startLedger` onward exactly once.
 * The final range is open-ended (`toLedger: null`) so future events always
 * have an explicit decoder.
 */
export function normalizeEventSchemaRanges(
  ranges: unknown,
  startLedger: number,
  fallbackVersion: EventSchemaVersion,
): EventSchemaRange[] {
  const input =
    Array.isArray(ranges) && ranges.length > 0
      ? ranges
      : [{ fromLedger: startLedger, toLedger: null, eventSchemaVersion: fallbackVersion }];

  let expectedFrom = startLedger;
  const normalized: EventSchemaRange[] = [];
  for (let index = 0; index < input.length; index += 1) {
    const value = input[index];
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new ContractConfigError('Each event schema range must be an object', 'eventSchemaRanges');
    }

    const range = value as Record<string, unknown>;
    const fromLedger = range.fromLedger;
    const toLedger = range.toLedger;
    const version = range.eventSchemaVersion;
    if (
      !Number.isInteger(fromLedger) ||
      fromLedger !== expectedFrom ||
      (toLedger !== null && (!Number.isInteger(toLedger) || Number(toLedger) < Number(fromLedger)))
    ) {
      throw new ContractConfigError(
        'Ranges must be contiguous, non-overlapping, and begin at startLedger',
        'eventSchemaRanges',
      );
    }
    if (
      typeof version !== 'number' ||
      !SUPPORTED_EVENT_SCHEMA_VERSIONS.includes(version as EventSchemaVersion)
    ) {
      throw new ContractConfigError(
        `eventSchemaVersion must be one of: ${SUPPORTED_EVENT_SCHEMA_VERSIONS.join(', ')}`,
        'eventSchemaRanges',
      );
    }
    if (toLedger === null && index !== input.length - 1) {
      throw new ContractConfigError('Only the final range may be open-ended', 'eventSchemaRanges');
    }
    if (toLedger !== null && index === input.length - 1) {
      throw new ContractConfigError('The final range must be open-ended', 'eventSchemaRanges');
    }

    normalized.push({
      fromLedger: Number(fromLedger),
      toLedger: toLedger === null ? null : Number(toLedger),
      eventSchemaVersion: version as EventSchemaVersion,
    });
    expectedFrom = toLedger === null ? Number.MAX_SAFE_INTEGER : Number(toLedger) + 1;
  }
  return normalized;
}

export function selectEventSchemaVersion(
  ranges: EventSchemaRange[],
  ledger: number,
): EventSchemaVersion {
  const range = ranges.find(
    ({ fromLedger, toLedger }) =>
      ledger >= fromLedger && (toLedger === null || ledger <= toLedger),
  );
  if (!range) {
    throw new ContractConfigError(
      `No event schema range covers ledger ${ledger}`,
      'eventSchemaRanges',
    );
  }
  return range.eventSchemaVersion;
}

/**
 * Per-contract indexing configuration.
 *
 * A single contract address may be indexed on multiple networks, and multiple
 * deployments (distinct addresses) may be indexed on the same network. Each
 * configuration is uniquely identified by the combination of
 * `contractAddress` + `networkPassphrase` (see {@link computeConfigKey}).
 */
export interface ContractIndexingConfig {
  /** Stellar contract address (C... StrKey, 56 chars). */
  contractAddress: string;
  network?: string;
  /** Stellar network passphrase identifying the network. */
  networkPassphrase: string;
  /** Ledger to begin indexing from (inclusive). Must be >= 0. */
  startLedger: number;
  /** Version of the event schema this contract's events are decoded with. */
  eventSchemaVersion: EventSchemaVersion;
  /** Inclusive activation ranges for decoder versions. */
  eventSchemaRanges?: EventSchemaRange[];
  /** Whether indexing is currently enabled for this configuration. */
  enabled: boolean;
}

/**
 * Error thrown when a contract indexing configuration is invalid.
 */
export class ContractConfigError extends Error {
  readonly field: string;

  constructor(message: string, field: string) {
    super(message);
    this.name = 'ContractConfigError';
    this.field = field;
    Object.setPrototypeOf(this, ContractConfigError.prototype);
  }
}

/**
 * Stellar contract address format: a `C` followed by 55 base32 characters
 * (total length 56). This mirrors the StrKey encoding for contract IDs.
 */
const CONTRACT_ADDRESS_REGEX = /^C[A-Z2-7]{55}$/;

/**
 * Validates a single contract indexing configuration.
 *
 * @throws {ContractConfigError} when any field is invalid.
 */
export function validateContractConfig(config: ContractIndexingConfig): void {
  if (!config || typeof config !== 'object') {
    throw new ContractConfigError('Configuration must be an object', 'config');
  }

  if (
    typeof config.contractAddress !== 'string' ||
    !CONTRACT_ADDRESS_REGEX.test(config.contractAddress)
  ) {
    throw new ContractConfigError(
      'contractAddress must be a valid Stellar contract address (C... StrKey, 56 chars)',
      'contractAddress',
    );
  }

  if (
    typeof config.networkPassphrase !== 'string' ||
    config.networkPassphrase.trim().length === 0
  ) {
    throw new ContractConfigError(
      'networkPassphrase must be a non-empty string',
      'networkPassphrase',
    );
  }

  if (
    typeof config.startLedger !== 'number' ||
    !Number.isInteger(config.startLedger) ||
    config.startLedger < 0
  ) {
    throw new ContractConfigError(
      'startLedger must be a non-negative integer',
      'startLedger',
    );
  }

  if (
    !SUPPORTED_EVENT_SCHEMA_VERSIONS.includes(
      config.eventSchemaVersion as EventSchemaVersion,
    )
  ) {
    throw new ContractConfigError(
      `eventSchemaVersion must be one of: ${SUPPORTED_EVENT_SCHEMA_VERSIONS.join(', ')}`,
      'eventSchemaVersion',
    );
  }

  if (config.eventSchemaRanges !== undefined) {
    normalizeEventSchemaRanges(
      config.eventSchemaRanges,
      config.startLedger,
      config.eventSchemaVersion,
    );
  }

  if (typeof config.enabled !== 'boolean') {
    throw new ContractConfigError('enabled must be a boolean', 'enabled');
  }
}

/**
 * Computes a stable key for a configuration from its contract address and
 * network passphrase. This isolates cursors and event schemas per deployment
 * and per network, so the same address on different networks (or different
 * addresses on the same network) never collide.
 */
export function computeConfigKey(
  contractAddress: string,
  networkPassphrase: string,
): string {
  return `${networkPassphrase}::${contractAddress}`;
}

/**
 * Loads all enabled contract indexing configurations from Prisma.
 *
 * Invalid persisted rows are skipped (and reported via the optional logger)
 * rather than aborting the whole indexing run.
 */
export async function loadEnabledConfigs(
  prisma: PrismaClient,
  logger: Pick<Console, 'warn'> = console,
): Promise<ContractIndexingConfig[]> {
  const rows = await prisma.indexerContractConfig.findMany({
    where: { enabled: true },
    orderBy: [{ networkPassphrase: 'asc' }, { contractAddress: 'asc' }],
  });

  const configs: ContractIndexingConfig[] = [];
  for (const row of rows) {
    try {
      const config: ContractIndexingConfig = {
        contractAddress: row.contractAddress,
        networkPassphrase: row.networkPassphrase,
        startLedger: row.startLedger,
        eventSchemaVersion: row.eventSchemaVersion as EventSchemaVersion,
        eventSchemaRanges: normalizeEventSchemaRanges(
          row.eventSchemaRanges,
          row.startLedger,
          row.eventSchemaVersion as EventSchemaVersion,
        ),
        network: row.network,
        enabled: row.enabled,
      };
      validateContractConfig(config);
      configs.push(config);
    } catch (err) {
      if (err instanceof ContractConfigError) {
        logger.warn(
          `Skipping invalid contract indexing config (${computeConfigKey(
            row.contractAddress,
            row.networkPassphrase,
          )}): ${err.message}`,
        );
      } else {
        throw err;
      }
    }
  }

  return configs;
}

/**
 * Creates or updates a contract indexing configuration.
 *
 * @throws {ContractConfigError} when the configuration is invalid.
 */
export async function upsertConfig(
  prisma: PrismaClient,
  config: ContractIndexingConfig,
): Promise<ContractIndexingConfig> {
  validateContractConfig(config);

  const configKey = computeConfigKey(config.contractAddress, config.networkPassphrase);
  const row = await prisma.indexerContractConfig.upsert({
    where: {
      contractAddress_networkPassphrase: {
        contractAddress: config.contractAddress,
        networkPassphrase: config.networkPassphrase,
      },
    },
    create: {
      configKey,
      network: config.network ?? config.networkPassphrase,
      contractAddress: config.contractAddress,
      networkPassphrase: config.networkPassphrase,
      startLedger: config.startLedger,
      eventSchemaVersion: config.eventSchemaVersion,
      eventSchemaRanges: normalizeEventSchemaRanges(
        config.eventSchemaRanges,
        config.startLedger,
        config.eventSchemaVersion,
      ),
      enabled: config.enabled,
    },
    update: {
      network: config.network ?? config.networkPassphrase,
      startLedger: config.startLedger,
      eventSchemaVersion: config.eventSchemaVersion,
      eventSchemaRanges: normalizeEventSchemaRanges(
        config.eventSchemaRanges,
        config.startLedger,
        config.eventSchemaVersion,
      ),
      enabled: config.enabled,
    },
  });

  return {
    contractAddress: row.contractAddress,
    network: row.network,
    networkPassphrase: row.networkPassphrase,
    startLedger: row.startLedger,
    eventSchemaVersion: row.eventSchemaVersion as EventSchemaVersion,
    eventSchemaRanges: normalizeEventSchemaRanges(
      row.eventSchemaRanges,
      row.startLedger,
      row.eventSchemaVersion as EventSchemaVersion,
    ),
    enabled: row.enabled,
  };
}

/**
 * Disables a contract indexing configuration without deleting it, preserving
 * its cursor for potential re-enablement.
 *
 * @throws {ContractConfigError} when the address or passphrase is invalid.
 */
export async function disableConfig(
  prisma: PrismaClient,
  contractAddress: string,
  networkPassphrase: string,
): Promise<void> {
  if (!CONTRACT_ADDRESS_REGEX.test(contractAddress)) {
    throw new ContractConfigError(
      'contractAddress must be a valid Stellar contract address (C... StrKey, 56 chars)',
      'contractAddress',
    );
  }
  if (typeof networkPassphrase !== 'string' || networkPassphrase.trim().length === 0) {
    throw new ContractConfigError(
      'networkPassphrase must be a non-empty string',
      'networkPassphrase',
    );
  }

  await prisma.indexerContractConfig.update({
    where: {
      contractAddress_networkPassphrase: { contractAddress, networkPassphrase },
    },
    data: { enabled: false },
  });
}

/**
 * Per-config operator status: cursor position, lag, and network identity.
 */
export interface OperatorConfigStatus {
  configKey: string;
  contractAddress: string;
  networkPassphrase: string;
  enabled: boolean;
  eventSchemaVersion: EventSchemaVersion;
  eventSchemaRanges: EventSchemaRange[];
  startLedger: number;
  /** Last successfully indexed ledger, or null if none yet. */
  lastIndexedLedger: number | null;
  /** Latest ledger known on the network, or null if unknown. */
  latestLedger: number | null;
  /** Lag in ledgers (latestLedger - lastIndexedLedger), or null if unknown. */
  lag: number | null;
}

/**
 * Returns operator-facing status for every configured contract, including
 * cursor position, lag, and network identity. This lets operators inspect
 * two deployments on one network and the same address on separate networks.
 */
export async function getOperatorStatus(
  prisma: PrismaClient,
): Promise<OperatorConfigStatus[]> {
  const rows = await prisma.indexerContractConfig.findMany({
    orderBy: [{ networkPassphrase: 'asc' }, { contractAddress: 'asc' }],
  });

  return rows.map((row) => {
    const lastIndexedLedger = row.lastLedger;
    const latestLedger: number | null = null;
    const lag =
      lastIndexedLedger !== null && latestLedger !== null
        ? Math.max(0, latestLedger - lastIndexedLedger)
        : null;

    return {
      configKey: row.configKey,
      contractAddress: row.contractAddress,
      networkPassphrase: row.networkPassphrase,
      enabled: row.enabled,
      eventSchemaVersion: row.eventSchemaVersion as EventSchemaVersion,
      eventSchemaRanges: normalizeEventSchemaRanges(
        row.eventSchemaRanges,
        row.startLedger,
        row.eventSchemaVersion as EventSchemaVersion,
      ),
      startLedger: row.startLedger,
      lastIndexedLedger,
      latestLedger,
      lag,
    };
  });
}

export function validateContractIndexerConfig(
  input: ContractIndexerConfigInput,
): { valid: boolean; errors: ContractIndexerValidationError[] } {
  const errors: ContractIndexerValidationError[] = [];
  if (!input || typeof input !== 'object') {
    return {
      valid: false,
      errors: [{ field: 'config', message: 'Configuration must be an object' }],
    };
  }
  if (typeof input.network !== 'string' || input.network.trim() === '') {
    errors.push({ field: 'network', message: 'network must be a non-empty string' });
  }
  if (input.label !== undefined && (typeof input.label !== 'string' || input.label.length > 100)) {
    errors.push({ field: 'label', message: 'label must be a string of at most 100 characters' });
  }

  try {
    const eventSchemaVersion = input.eventSchemaVersion ?? 1;
    validateContractConfig({
      contractAddress: input.contractAddress,
      networkPassphrase: input.networkPassphrase,
      startLedger: input.startLedger ?? 0,
      eventSchemaVersion,
      eventSchemaRanges: input.eventSchemaRanges,
      enabled: input.enabled ?? true,
    });
  } catch (error) {
    if (error instanceof ContractConfigError) {
      errors.push({ field: error.field, message: error.message });
    } else {
      throw error;
    }
  }
  return { valid: errors.length === 0, errors };
}

export type { Prisma };