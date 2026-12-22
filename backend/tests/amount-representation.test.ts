import { beforeEach, describe, expect, it } from 'vitest';
import {
  addStreamAmountRepresentations,
  createStreamAmountRepresentation,
} from '../src/lib/amount-representation.js';
import { resetTokenMetadata, upsertTokenMetadata } from '../src/lib/token-metadata.js';

describe('stream amount representation', () => {
  beforeEach(() => resetTokenMetadata());

  it('preserves zero and signed i128 boundary values as exact base-unit strings', () => {
    const rawValues = [
      '0',
      '170141183460469231731687303715884105727',
      '-170141183460469231731687303715884105728',
    ];

    for (const raw of rawValues) {
      expect(
        createStreamAmountRepresentation(raw, 'testnet', 'C_UNKNOWN').raw,
      ).toBe(raw);
    }
  });

  it('adds companion values without changing legacy raw fields', () => {
    const stream = {
      tokenAddress: 'C_UNKNOWN',
      depositedAmount: '0',
      withdrawnAmount: '2500',
      ratePerSecond: '100',
    };

    expect(addStreamAmountRepresentations(stream, 'testnet')).toMatchObject({
      depositedAmount: '0',
      amounts: {
        depositedAmount: {
          raw: '0',
          unit: 'base',
          asset: { network: 'testnet', contractAddress: 'C_UNKNOWN' },
        },
        withdrawnAmount: { raw: '2500' },
        ratePerSecond: { raw: '100' },
      },
    });
  });

  it('does not infer decimals when exact verified metadata is missing', () => {
    expect(
      createStreamAmountRepresentation('0', 'testnet', 'C_UNKNOWN'),
    ).toEqual({
      raw: '0',
      unit: 'base',
      asset: { network: 'testnet', contractAddress: 'C_UNKNOWN' },
      decimals: null,
      decimalsStatus: 'unavailable',
      decimalsSource: null,
    });

    upsertTokenMetadata({
      symbol: 'HINT',
      name: 'Hint Asset',
      decimals: 9,
      contractAddress: 'C_HINT',
      network: 'testnet',
      type: 'credit_alphanum4',
      verified: true,
      source: 'cache',
    });

    expect(
      createStreamAmountRepresentation('3', 'testnet', 'C_HINT').decimals,
    ).toBeNull();
  });

  it('resolves decimals by both network and contract, never by ticker alone', () => {
    upsertTokenMetadata({
      symbol: 'MAIN',
      name: 'Mainnet Asset',
      decimals: 6,
      contractAddress: 'C_SHARED',
      addresses: [{ network: 'mainnet', contractAddress: 'C_SHARED' }],
      type: 'credit_alphanum4',
      verified: true,
    });
    upsertTokenMetadata({
      symbol: 'TEST',
      name: 'Testnet Asset',
      decimals: 9,
      contractAddress: 'C_SHARED',
      addresses: [{ network: 'testnet', contractAddress: 'C_SHARED' }],
      type: 'credit_alphanum4',
      verified: true,
    });

    expect(
      createStreamAmountRepresentation('1', 'mainnet', 'C_SHARED'),
    ).toMatchObject({
      decimals: 6,
      decimalsStatus: 'verified',
      asset: { network: 'mainnet', contractAddress: 'C_SHARED' },
    });
    expect(
      createStreamAmountRepresentation('1', 'testnet', 'C_SHARED'),
    ).toMatchObject({
      decimals: 9,
      decimalsStatus: 'verified',
      asset: { network: 'testnet', contractAddress: 'C_SHARED' },
    });
    expect(
      createStreamAmountRepresentation('1', 'futurenet', 'C_SHARED').decimals,
    ).toBeNull();
    expect(
      createStreamAmountRepresentation('1', 'mainnet', 'C_OTHER').decimals,
    ).toBeNull();
  });
});
