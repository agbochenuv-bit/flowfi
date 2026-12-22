import { createHash } from 'node:crypto';

export type TokenMetadataTrustLevel = 'verified' | 'cached' | 'fallback' | 'unknown';
export type TokenVerificationStatus = 'verified' | 'unverified' | 'unknown';
export type HistoricalValuationFlagCode =
  | 'DECIMALS_CHANGED'
  | 'ISSUER_CHANGED'
  | 'VERIFICATION_CHANGED'
  | 'PROVENANCE_CHANGED'
  | 'DECIMALS_MISSING'
  | 'ISSUER_MISSING'
  | 'METADATA_STALE';
export type FlagResolutionStatus = 'flagged' | 'resolved' | 'waived';
export type MetadataChangeField =
  | 'decimals'
  | 'issuer'
  | 'verificationStatus'
  | 'source'
  | 'stale';

export interface ValuationPeriod {
  start: string;
  end: string;
}

export interface TokenMetadataObservationInput {
  symbol: string;
  network: string;
  issuer?: string | null;
  decimals?: number | null;
  verificationStatus?: TokenVerificationStatus;
  source: string;
  trustLevel?: TokenMetadataTrustLevel;
  observedAt?: string;
  stale?: boolean;
  staleReason?: string;
}

export interface TokenMetadataObservation {
  id: string;
  symbol: string;
  network: string;
  issuer: string | null;
  decimals: number | null;
  verificationStatus: TokenVerificationStatus;
  source: string;
  trustLevel: TokenMetadataTrustLevel;
  observedAt: string;
  stale: boolean;
  staleReason?: string;
}

export interface FiatPriceObservation {
  currency: string;
  amountPerToken: string;
  observedAt: string;
  source: string;
}

export interface ValuationConversionInput {
  period: ValuationPeriod;
  token: {
    symbol: string;
    network: string;
    amountBaseUnits: string;
    scopeId?: string;
  };
  observation: TokenMetadataObservationInput;
  price?: FiatPriceObservation;
}

export interface ValuationConversionRecord {
  id: string;
  periodKey: string;
  period: ValuationPeriod;
  symbol: string;
  network: string;
  amountBaseUnits: string;
  displayAmount: string | null;
  fiatValue: string | null;
  fiatCurrency: string | null;
  priceObservation?: FiatPriceObservation;
  observationId: string;
  observation: TokenMetadataObservation;
  flagCodes: HistoricalValuationFlagCode[];
  createdAt: string;
}

export interface HistoricalValuationFlag {
  id: string;
  conversionId: string;
  periodKey: string;
  period: ValuationPeriod;
  symbol: string;
  network: string;
  code: HistoricalValuationFlagCode;
  amountBaseUnits: string;
  observationId: string;
  previousObservationId?: string;
  observedAt: string;
  detail: string;
  resolutionStatus: FlagResolutionStatus;
  approvedBy?: string;
  note?: string;
  resolvedAt?: string;
  createdAt: string;
}

export interface MetadataComparison {
  changedFields: MetadataChangeField[];
  codes: HistoricalValuationFlagCode[];
  amountBaseUnitsUnchanged: boolean;
}

export interface RecordConversionResult {
  applied: boolean;
  conversion: ValuationConversionRecord;
  flags: HistoricalValuationFlag[];
  comparison?: MetadataComparison;
}

export interface HistoricalValuationStore {
  saveObservation(observation: TokenMetadataObservation): void;
  findConversionByPeriod(periodKey: string): ValuationConversionRecord | undefined;
  saveConversion(conversion: ValuationConversionRecord): void;
  saveFlags(flags: HistoricalValuationFlag[]): void;
  listFlags(filter?: Partial<{
    code: HistoricalValuationFlagCode;
    resolutionStatus: FlagResolutionStatus;
    symbol: string;
    network: string;
    periodKey: string;
  }>): HistoricalValuationFlag[];
  resolveFlag(
    flagId: string,
    resolution: { status: Extract<FlagResolutionStatus, 'resolved' | 'waived'>; approvedBy: string; note: string },
  ): HistoricalValuationFlag | undefined;
  clear(): void;
}

function hash(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(value))
    .digest('hex');
}

function normalizeTimestamp(value: string | undefined): string {
  const raw = value ?? new Date().toISOString();
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) throw new Error('invalid_timestamp');
  return new Date(ms).toISOString();
}

function normalizePeriod(period: ValuationPeriod): ValuationPeriod {
  const start = normalizeTimestamp(period.start);
  const end = normalizeTimestamp(period.end);
  if (Date.parse(start) > Date.parse(end)) throw new Error('period_start_after_end');
  return { start, end };
}

function normalizeBaseUnits(value: string): string {
  if (typeof value !== 'string' || !/^-?\d+$/.test(value.trim())) {
    throw new Error('amountBaseUnits must be an exact base-unit integer string');
  }
  return value.trim();
}

function normalizePrice(price: FiatPriceObservation): FiatPriceObservation {
  if (!price.currency.trim() || !price.source.trim()) throw new Error('invalid_price_observation');
  if (!/^\d+(?:\.\d+)?$/.test(price.amountPerToken.trim())) {
    throw new Error('amountPerToken must be a non-negative decimal string');
  }
  return {
    currency: price.currency.trim().toUpperCase(),
    amountPerToken: price.amountPerToken.trim(),
    observedAt: normalizeTimestamp(price.observedAt),
    source: price.source.trim(),
  };
}

function copyObservation(observation: TokenMetadataObservation): TokenMetadataObservation {
  return {
    ...observation,
    ...(observation.staleReason ? { staleReason: observation.staleReason } : {}),
  };
}

function copyConversion(conversion: ValuationConversionRecord): ValuationConversionRecord {
  return {
    ...conversion,
    period: { ...conversion.period },
    observation: copyObservation(conversion.observation),
    flagCodes: [...conversion.flagCodes],
    ...(conversion.priceObservation ? { priceObservation: { ...conversion.priceObservation } } : {}),
  };
}

function copyFlag(flag: HistoricalValuationFlag): HistoricalValuationFlag {
  return {
    ...flag,
    period: { ...flag.period },
    ...(flag.previousObservationId ? { previousObservationId: flag.previousObservationId } : {}),
    ...(flag.approvedBy ? { approvedBy: flag.approvedBy } : {}),
    ...(flag.note ? { note: flag.note } : {}),
    ...(flag.resolvedAt ? { resolvedAt: flag.resolvedAt } : {}),
  };
}

export function buildObservation(
  input: TokenMetadataObservationInput,
): TokenMetadataObservation {
  const symbol = input.symbol?.trim().toUpperCase();
  const network = input.network?.trim();
  const source = input.source?.trim();
  if (!symbol || !network || !source) throw new Error('symbol, network and source are required');

  const decimals = input.decimals ?? null;
  if (decimals !== null && (!Number.isInteger(decimals) || decimals < 0 || decimals > 18)) {
    throw new Error('decimals must be an integer between 0 and 18 or null');
  }

  const issuer = input.issuer?.trim() || null;
  const verificationStatus = input.verificationStatus ?? 'unknown';
  const trustLevel = input.trustLevel ?? 'unknown';
  const observedAt = normalizeTimestamp(input.observedAt);
  const stale = input.stale ?? false;
  const staleReason = input.staleReason?.trim() || undefined;

  const canonical = {
    symbol,
    network,
    issuer,
    decimals,
    verificationStatus,
    source,
    trustLevel,
    observedAt,
    stale,
    ...(staleReason ? { staleReason } : {}),
  };

  return {
    id: hash(canonical),
    ...canonical,
  };
}

export function convertBaseUnitsToDisplay(
  amountBaseUnits: string,
  decimals: number | null,
): string | null {
  const amount = BigInt(normalizeBaseUnits(amountBaseUnits));
  if (decimals === null) return null;
  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  const factor = 10n ** BigInt(decimals);
  const whole = absolute / factor;
  const fraction = (absolute % factor).toString().padStart(decimals, '0');
  const rendered = decimals === 0 ? whole.toString() : `${whole}.${fraction}`;
  return negative ? `-${rendered}` : rendered;
}

export function convertBaseUnitsToFiat(
  amountBaseUnits: string,
  decimals: number | null,
  price: FiatPriceObservation,
): string | null {
  if (decimals === null) return null;
  const normalized = normalizePrice(price);
  const amount = BigInt(normalizeBaseUnits(amountBaseUnits));
  const [integer = '0', fraction = ''] = normalized.amountPerToken.split('.');
  const numerator = BigInt(`${integer}${fraction}`);
  const priceScale = 10n ** BigInt(fraction.length);
  const amountScale = 10n ** BigInt(decimals);
  const valueScale = 10n ** 18n;
  const scaled = (amount * numerator * valueScale) / (amountScale * priceScale);
  return convertBaseUnitsToDisplay(scaled.toString(), 18);
}

export function compareMetadataObservations(
  previous: TokenMetadataObservation,
  current: TokenMetadataObservation,
): { changedFields: MetadataChangeField[]; codes: HistoricalValuationFlagCode[] } {
  const changedFields: MetadataChangeField[] = [];
  const codes: HistoricalValuationFlagCode[] = [];

  if (previous.decimals !== current.decimals) {
    changedFields.push('decimals');
    codes.push(current.decimals === null ? 'DECIMALS_MISSING' : 'DECIMALS_CHANGED');
  }
  if (previous.issuer !== current.issuer) {
    changedFields.push('issuer');
    codes.push(current.issuer === null ? 'ISSUER_MISSING' : 'ISSUER_CHANGED');
  }
  if (previous.verificationStatus !== current.verificationStatus) {
    changedFields.push('verificationStatus');
    codes.push('VERIFICATION_CHANGED');
  }
  if (
    previous.source !== current.source ||
    previous.trustLevel !== current.trustLevel ||
    previous.staleReason !== current.staleReason
  ) {
    changedFields.push('source');
    codes.push('PROVENANCE_CHANGED');
  }
  if (previous.stale !== current.stale) {
    changedFields.push('stale');
  }
  if (current.stale && !codes.includes('METADATA_STALE')) {
    codes.push('METADATA_STALE');
  }

  return { changedFields, codes };
}

export class InMemoryHistoricalValuationStore implements HistoricalValuationStore {
  private readonly observations = new Map<string, TokenMetadataObservation>();
  private readonly conversions = new Map<string, ValuationConversionRecord>();
  private readonly flags = new Map<string, HistoricalValuationFlag>();

  saveObservation(observation: TokenMetadataObservation): void {
    this.observations.set(observation.id, copyObservation(observation));
  }

  findConversionByPeriod(periodKey: string): ValuationConversionRecord | undefined {
    const conversion = this.conversions.get(periodKey);
    return conversion ? copyConversion(conversion) : undefined;
  }

  saveConversion(conversion: ValuationConversionRecord): void {
    this.conversions.set(conversion.periodKey, copyConversion(conversion));
  }

  saveFlags(flags: HistoricalValuationFlag[]): void {
    for (const flag of flags) this.flags.set(flag.id, copyFlag(flag));
  }

  listFlags(filter?: Parameters<HistoricalValuationStore['listFlags']>[0]): HistoricalValuationFlag[] {
    return [...this.flags.values()]
      .filter((flag) => !filter || (
        (filter.code === undefined || flag.code === filter.code) &&
        (filter.resolutionStatus === undefined || flag.resolutionStatus === filter.resolutionStatus) &&
        (filter.symbol === undefined || flag.symbol === filter.symbol.toUpperCase()) &&
        (filter.network === undefined || flag.network === filter.network) &&
        (filter.periodKey === undefined || flag.periodKey === filter.periodKey)
      ))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(copyFlag);
  }

  resolveFlag(
    flagId: string,
    resolution: { status: 'resolved' | 'waived'; approvedBy: string; note: string },
  ): HistoricalValuationFlag | undefined {
    const existing = this.flags.get(flagId);
    if (!existing) return undefined;
    const updated: HistoricalValuationFlag = {
      ...existing,
      resolutionStatus: resolution.status,
      approvedBy: resolution.approvedBy,
      note: resolution.note,
      resolvedAt: new Date().toISOString(),
    };
    this.flags.set(flagId, updated);
    return copyFlag(updated);
  }

  clear(): void {
    this.observations.clear();
    this.conversions.clear();
    this.flags.clear();
  }
}

export class HistoricalValuationLedger {
  constructor(private readonly store: HistoricalValuationStore = new InMemoryHistoricalValuationStore()) {}

  getStore(): HistoricalValuationStore {
    return this.store;
  }

  reset(): void {
    this.store.clear();
  }

  recordObservation(input: TokenMetadataObservationInput): TokenMetadataObservation {
    const observation = buildObservation(input);
    this.store.saveObservation(observation);
    return copyObservation(observation);
  }

  recordConversion(input: ValuationConversionInput): RecordConversionResult {
    const period = normalizePeriod(input.period);
    const symbol = input.token.symbol?.trim().toUpperCase();
    const network = input.token.network?.trim();
    if (!symbol || !network) throw new Error('token symbol and network are required');
    const amountBaseUnits = normalizeBaseUnits(input.token.amountBaseUnits);
    const observation = buildObservation(input.observation);
    const periodKey = hash({ network, symbol, scopeId: input.token.scopeId ?? null, period });
    const previous = this.store.findConversionByPeriod(periodKey);

    if (previous) {
      if (previous.amountBaseUnits !== amountBaseUnits) {
        throw new Error('base_units_changed_for_historical_period');
      }

      const { changedFields, codes } = compareMetadataObservations(
        previous.observation,
        observation,
      );
      if (codes.length === 0) {
        return { applied: false, conversion: copyConversion(previous), flags: [] };
      }

      this.store.saveObservation(observation);
      const createdAt = new Date().toISOString();
      const flags = codes.map((code) => this.buildFlag({
        code,
        conversion: previous,
        observation,
        previousObservationId: previous.observationId,
        createdAt,
        detail: `Metadata change in ${changedFields.join(', ') || 'provenance'} affects the already recorded period; base units were preserved`,
      }));
      this.store.saveFlags(flags);
      return {
        applied: false,
        conversion: copyConversion(previous),
        flags,
        comparison: {
          changedFields,
          codes,
          amountBaseUnitsUnchanged: true,
        },
      };
    }

    const price = input.price ? normalizePrice(input.price) : undefined;
    const displayAmount = convertBaseUnitsToDisplay(amountBaseUnits, observation.decimals);
    const fiatValue = price
      ? convertBaseUnitsToFiat(amountBaseUnits, observation.decimals, price)
      : null;
    const flagCodes: HistoricalValuationFlagCode[] = [];
    if (observation.decimals === null) flagCodes.push('DECIMALS_MISSING');
    if (observation.issuer === null) flagCodes.push('ISSUER_MISSING');
    if (observation.stale) flagCodes.push('METADATA_STALE');

    const conversion: ValuationConversionRecord = {
      id: hash({ periodKey, observationId: observation.id, amountBaseUnits, price }),
      periodKey,
      period,
      symbol,
      network,
      amountBaseUnits,
      displayAmount,
      fiatValue,
      fiatCurrency: price?.currency ?? null,
      ...(price ? { priceObservation: price } : {}),
      observationId: observation.id,
      observation: copyObservation(observation),
      flagCodes,
      createdAt: new Date().toISOString(),
    };

    this.store.saveObservation(observation);
    this.store.saveConversion(conversion);
    const createdAt = conversion.createdAt;
    const flags = flagCodes.map((code) => this.buildFlag({
      code,
      conversion,
      observation,
      createdAt,
      detail: code === 'DECIMALS_MISSING'
        ? 'Decimals were not observed; no display or fiat value was derived'
        : code === 'ISSUER_MISSING'
          ? 'Issuer was not observed; valuation provenance is incomplete'
          : 'Metadata was stale at observation time',
    }));
    this.store.saveFlags(flags);

    return { applied: true, conversion: copyConversion(conversion), flags };
  }

  listFlags(filter?: Parameters<HistoricalValuationStore['listFlags']>[0]): HistoricalValuationFlag[] {
    return this.store.listFlags(filter);
  }

  resolveFlag(
    flagId: string,
    resolution: { status: 'resolved' | 'waived'; approvedBy: string; note: string },
  ): HistoricalValuationFlag {
    const updated = this.store.resolveFlag(flagId, resolution);
    if (!updated) throw new Error('historical_valuation_flag_not_found');
    return updated;
  }

  private buildFlag(input: {
    code: HistoricalValuationFlagCode;
    conversion: ValuationConversionRecord;
    observation: TokenMetadataObservation;
    previousObservationId?: string;
    createdAt: string;
    detail: string;
  }): HistoricalValuationFlag {
    return {
      id: hash({
        conversionId: input.conversion.id,
        code: input.code,
        observationId: input.observation.id,
        previousObservationId: input.previousObservationId ?? null,
      }),
      conversionId: input.conversion.id,
      periodKey: input.conversion.periodKey,
      period: { ...input.conversion.period },
      symbol: input.conversion.symbol,
      network: input.conversion.network,
      code: input.code,
      amountBaseUnits: input.conversion.amountBaseUnits,
      observationId: input.observation.id,
      ...(input.previousObservationId ? { previousObservationId: input.previousObservationId } : {}),
      observedAt: input.observation.observedAt,
      detail: input.detail,
      resolutionStatus: 'flagged',
      createdAt: input.createdAt,
    };
  }
}

export const historicalValuationLedger = new HistoricalValuationLedger();
