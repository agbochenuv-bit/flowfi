import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

export type ForecastValueKind = 'realized' | 'forecast';

export interface ForecastAssumption {
  rate: {
    annualRateBps: number;
    compounding: 'simple' | 'compound';
    source: string;
  };
  schedule: {
    cadence: 'daily' | 'weekly' | 'monthly' | 'custom';
    nextRunAt: string | null;
    occurrences: number;
  };
  pause: {
    paused: boolean;
    pausedAt: string | null;
    resumeAt: string | null;
  };
  asset: {
    code: string;
    decimals: number;
    baseUnit: string;
  };
}

export interface UncertaintyBand {
  scenario: 'low' | 'base' | 'high';
  amountBaseUnits: string;
  probabilityBps: number;
}

export interface CashflowForecastPoint {
  kind: ForecastValueKind;
  asOfLedgerCheckpoint: number;
  periodStart: string;
  periodEnd: string;
  realizedAmountBaseUnits: string;
  forecastAmountBaseUnits: string;
  uncertaintyBands: UncertaintyBand[];
  assumptions: ForecastAssumption;
}

export interface CashflowForecastResult {
  asOfLedgerCheckpoint: number;
  generatedAt: string;
  points: CashflowForecastPoint[];
  disclaimer: string;
}

const FORECAST_DISCLAIMER =
  'Forecast values are model outputs based on stated assumptions and are not guaranteed. ' +
  'They are not on-chain balances and do not represent settled funds.';

function toBaseUnits(amount: number, decimals: number): string {
  const factor = 10 ** decimals;
  return BigInt(Math.round(amount * factor)).toString();
}

function applyRate(amount: number, annualRateBps: number, years: number): number {
  return amount * (1 + (annualRateBps / 10000) * years);
}

export async function getCashflowForecast(
  accountId: string,
  asOfLedgerCheckpoint: number,
  now: Date = new Date(),
): Promise<CashflowForecastResult> {
  const streams = await prisma.cashflowStream.findMany({
    where: { accountId },
    orderBy: { nextRunAt: 'asc' },
  });

  const points: CashflowForecastPoint[] = streams.map((stream) => {
    const decimals = stream.assetDecimals ?? 7;
    const annualRateBps = stream.annualRateBps ?? 0;
    const paused = Boolean(stream.pausedAt);
    const occurrences = stream.occurrences ?? 1;
    const years = occurrences / 12;

    const baseAmount = Number(stream.amountBaseUnits) / 10 ** decimals;
    const projected = paused ? 0 : applyRate(baseAmount, annualRateBps, years);

    const low = projected * 0.9;
    const high = projected * 1.1;

    const periodStart = stream.nextRunAt ? stream.nextRunAt.toISOString() : now.toISOString();
    const periodEnd = stream.nextRunAt
      ? new Date(stream.nextRunAt.getTime() + occurrences * 30 * 24 * 60 * 60 * 1000).toISOString()
      : now.toISOString();

    return {
      kind: 'forecast',
      asOfLedgerCheckpoint,
      periodStart,
      periodEnd,
      realizedAmountBaseUnits: stream.realizedAmountBaseUnits ?? '0',
      forecastAmountBaseUnits: toBaseUnits(projected, decimals),
      uncertaintyBands: [
        { scenario: 'low', amountBaseUnits: toBaseUnits(low, decimals), probabilityBps: 2500 },
        { scenario: 'base', amountBaseUnits: toBaseUnits(projected, decimals), probabilityBps: 5000 },
        { scenario: 'high', amountBaseUnits: toBaseUnits(high, decimals), probabilityBps: 2500 },
      ],
      assumptions: {
        rate: {
          annualRateBps,
          compounding: 'simple',
          source: stream.rateSource ?? 'stream_config',
        },
        schedule: {
          cadence: stream.cadence ?? 'monthly',
          nextRunAt: stream.nextRunAt ? stream.nextRunAt.toISOString() : null,
          occurrences,
        },
        pause: {
          paused,
          pausedAt: stream.pausedAt ? stream.pausedAt.toISOString() : null,
          resumeAt: stream.resumeAt ? stream.resumeAt.toISOString() : null,
        },
        asset: {
          code: stream.assetCode ?? 'XLM',
          decimals,
          baseUnit: 'stroop',
        },
      },
    };
  });

  return {
    asOfLedgerCheckpoint,
    generatedAt: now.toISOString(),
    points,
    disclaimer: FORECAST_DISCLAIMER,
  };
}
