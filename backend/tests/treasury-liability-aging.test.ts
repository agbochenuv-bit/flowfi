import { describe, it, expect } from 'vitest';
import { buildTreasuryLiabilityAgingReport } from '../src/services/treasury-liability-aging.service.js';

describe('buildTreasuryLiabilityAgingReport', () => {
  it('groups active and paused streams into versioned buckets, excludes completed streams, and flags stale checkpoints', () => {
    const report = buildTreasuryLiabilityAgingReport({
      asOfTimestamp: '2026-12-31T00:00:00Z',
      staleThresholdSeconds: 300,
      checkpoints: [
        { network: 'mainnet', ledgerSequence: 1000, capturedAt: '2026-12-30T23:58:00Z' },
        { network: 'testnet', ledgerSequence: 500, capturedAt: '2026-12-30T22:00:00Z' }, // stale
      ],
      streams: [
        {
          streamId: '1',
          network: 'mainnet',
          assetCode: 'USDC',
          assetDecimals: 7,
          status: 'active',
          createdAt: '2026-12-20T00:00:00Z', // 11 days -> 0_30d
          ledgerSequence: 900,
          remainingLiabilityBaseUnits: '1000',
        },
        // Duplicate of stream 1 must only be counted once
        {
          streamId: '1',
          network: 'mainnet',
          assetCode: 'USDC',
          assetDecimals: 7,
          status: 'active',
          createdAt: '2026-12-20T00:00:00Z',
          ledgerSequence: 900,
          remainingLiabilityBaseUnits: '1000',
        },
        {
          streamId: '2',
          network: 'mainnet',
          assetCode: 'USDC',
          assetDecimals: 7,
          status: 'paused',
          createdAt: '2026-11-15T00:00:00Z', // 46 days -> 30_60d
          ledgerSequence: 950,
          remainingLiabilityBaseUnits: '2500',
        },
        {
          streamId: '3',
          network: 'mainnet',
          assetCode: 'USDC',
          assetDecimals: 7,
          status: 'completed',
          createdAt: '2026-09-01T00:00:00Z',
          ledgerSequence: 950,
          remainingLiabilityBaseUnits: '9999',
        },
        {
          streamId: '4',
          network: 'testnet',
          assetCode: 'XLM',
          assetDecimals: 7,
          status: 'active',
          createdAt: '2026-08-01T00:00:00Z', // >90 days -> 90d_plus
          ledgerSequence: 450,
          remainingLiabilityBaseUnits: '5000',
        },
      ],
    });

    expect(report.schemeVersion).toBe('v1');
    expect(report.hasStaleCheckpoints).toBe(true);
    expect(report.groups).toHaveLength(2);

    const mainnetUsdc = report.groups.find((g) => g.network === 'mainnet' && g.assetCode === 'USDC')!;
    expect(mainnetUsdc.isStale).toBe(false);
    expect(mainnetUsdc.totalActiveStreams).toBe(2);
    expect(mainnetUsdc.totalActiveLiabilityBaseUnits).toBe('3500');
    expect(mainnetUsdc.buckets.find((b) => b.bucketId === '0_30d')?.totalLiabilityBaseUnits).toBe('1000');
    expect(mainnetUsdc.buckets.find((b) => b.bucketId === '30_60d')?.pausedLiabilityBaseUnits).toBe('2500');

    const testnetXlm = report.groups.find((g) => g.network === 'testnet' && g.assetCode === 'XLM')!;
    expect(testnetXlm.isStale).toBe(true);
    expect(testnetXlm.buckets.find((b) => b.bucketId === '90d_plus')?.totalLiabilityBaseUnits).toBe('5000');
  });
});
