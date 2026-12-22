import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildObservation,
  convertBaseUnitsToDisplay,
  convertBaseUnitsToFiat,
  HistoricalValuationLedger,
  type FiatPriceObservation,
  type TokenMetadataObservationInput,
  type ValuationConversionInput,
  type ValuationPeriod,
} from '../src/services/historical-valuation.service.js';

type Fixture = {
  period: ValuationPeriod;
  token: { symbol: string; network: string; amountBaseUnits: string };
  price: FiatPriceObservation;
  observations: Record<string, TokenMetadataObservationInput>;
  expected: { displayAmount: string; fiatValue: string; baseUnits: string };
};

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/token-metadata-history.fixture.json', import.meta.url), 'utf8'),
) as Fixture;

function conversionInput(observation: TokenMetadataObservationInput): ValuationConversionInput {
  return {
    period: fixture.period,
    token: fixture.token,
    observation,
    price: fixture.price,
  };
}

function newLedger(): HistoricalValuationLedger {
  const ledger = new HistoricalValuationLedger();
  ledger.reset();
  return ledger;
}

describe('historical valuation metadata provenance', () => {
  it('binds provenance and observation time to the display/fiat boundary', () => {
    const { conversion, applied } = newLedger().recordConversion(
      conversionInput(fixture.observations.base!),
    );

    expect(applied).toBe(true);
    expect(conversion.amountBaseUnits).toBe(fixture.expected.baseUnits);
    expect(conversion.displayAmount).toBe(fixture.expected.displayAmount);
    expect(conversion.fiatValue).toBe(fixture.expected.fiatValue);
    expect(conversion.fiatCurrency).toBe('USD');
    expect(conversion.observation.observedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(conversion.observation.source).toBe('curated');
    expect(conversion.observation.verificationStatus).toBe('verified');
    expect(conversion.observationId).toBe(conversion.observation.id);
    expect(conversion.priceObservation?.source).toBe('price-fixture');
    expect(conversion.flagCodes).toEqual([]);
  });

  it('assigns a deterministic observation id to identical provenance', () => {
    const base = buildObservation(fixture.observations.base!);
    const repeated = buildObservation(fixture.observations.base!);
    expect(repeated.id).toBe(base.id);
  });
});

describe('historical metadata change detection', () => {
  it('flags a changed decimals observation without rewriting the recorded period', () => {
    const ledger = newLedger();
    const first = ledger.recordConversion(conversionInput(fixture.observations.base!));
    const second = ledger.recordConversion(conversionInput(fixture.observations.decimalsChanged!));

    expect(second.applied).toBe(false);
    expect(second.conversion.id).toBe(first.conversion.id);
    expect(second.conversion.displayAmount).toBe(fixture.expected.displayAmount);
    expect(second.conversion.fiatValue).toBe(fixture.expected.fiatValue);
    expect(second.conversion.amountBaseUnits).toBe(fixture.expected.baseUnits);
    expect(second.flags.map((flag) => flag.code)).toEqual(['DECIMALS_CHANGED']);
    expect(second.flags[0]?.previousObservationId).toBe(first.conversion.observationId);
    expect(second.comparison?.changedFields).toEqual(['decimals']);
    expect(second.comparison?.amountBaseUnitsUnchanged).toBe(true);
  });

  it('flags stale metadata while keeping the original conversion intact', () => {
    const ledger = newLedger();
    const first = ledger.recordConversion(conversionInput(fixture.observations.base!));
    const stale = ledger.recordConversion(conversionInput(fixture.observations.stale!));

    expect(stale.flags.map((flag) => flag.code)).toContain('METADATA_STALE');
    expect(stale.conversion.id).toBe(first.conversion.id);
    expect(stale.conversion.amountBaseUnits).toBe(fixture.expected.baseUnits);
    expect(stale.comparison?.changedFields).toContain('stale');
  });

  it('does not derive display or fiat values when decimals are missing', () => {
    const ledger = newLedger();
    const missing = ledger.recordConversion(conversionInput(fixture.observations.missingDecimals!));

    expect(missing.applied).toBe(true);
    expect(missing.conversion.displayAmount).toBeNull();
    expect(missing.conversion.fiatValue).toBeNull();
    expect(missing.flags.map((flag) => flag.code)).toEqual(['DECIMALS_MISSING']);
    expect(missing.conversion.amountBaseUnits).toBe(fixture.expected.baseUnits);
  });

  it('flags verification and issuer changes across snapshots with an unchanged amount', () => {
    const ledger = newLedger();
    ledger.recordConversion(conversionInput(fixture.observations.base!));

    const verification = ledger.recordConversion(
      conversionInput(fixture.observations.verificationChanged!),
    );
    expect(verification.flags.map((flag) => flag.code)).toEqual(['VERIFICATION_CHANGED']);
    expect(verification.comparison?.amountBaseUnitsUnchanged).toBe(true);
    expect(verification.conversion.amountBaseUnits).toBe(fixture.expected.baseUnits);

    const issuerChanged = ledger.recordConversion(
      conversionInput({
        ...fixture.observations.base!,
        issuer: 'CISSUERCHANGED',
        observedAt: '2026-12-19T00:00:00.000Z',
      }),
    );
    expect(issuerChanged.flags.map((flag) => flag.code)).toContain('ISSUER_CHANGED');
    expect(issuerChanged.conversion.amountBaseUnits).toBe(fixture.expected.baseUnits);
  });

  it('rejects an attempt to change base units for an already recorded period', () => {
    const ledger = newLedger();
    ledger.recordConversion(conversionInput(fixture.observations.base!));

    expect(() => ledger.recordConversion({
      ...conversionInput(fixture.observations.base!),
      token: { ...fixture.token, amountBaseUnits: '999' },
    })).toThrow('base_units_changed_for_historical_period');
  });

  it('resolves a flagged period with an auditable note without changing amounts', () => {
    const ledger = newLedger();
    const changed = ledger.recordConversion(conversionInput(fixture.observations.decimalsChanged!));
    const flag = changed.flags[0]!;

    const resolved = ledger.resolveFlag(flag.id, {
      status: 'resolved',
      approvedBy: 'finance-reviewer',
      note: 'Confirmed 7 decimals from issuer; original export retained',
    });

    expect(resolved.resolutionStatus).toBe('resolved');
    expect(resolved.approvedBy).toBe('finance-reviewer');
    expect(resolved.resolvedAt).toBeDefined();
    expect(resolved.amountBaseUnits).toBe(fixture.expected.baseUnits);
    expect(ledger.listFlags({ resolutionStatus: 'flagged' })).toEqual([]);
  });
});

describe('exact base-unit conversion helpers', () => {
  it('formats signed base units without floating point', () => {
    expect(convertBaseUnitsToDisplay('10000000', 7)).toBe('1.0000000');
    expect(convertBaseUnitsToDisplay('-5', 7)).toBe('-0.0000005');
    expect(convertBaseUnitsToDisplay('42', 0)).toBe('42');
    expect(convertBaseUnitsToDisplay('42', null)).toBeNull();
  });

  it('returns null fiat values when decimals are unavailable', () => {
    expect(convertBaseUnitsToFiat('10000000', null, fixture.price)).toBeNull();
  });
});
