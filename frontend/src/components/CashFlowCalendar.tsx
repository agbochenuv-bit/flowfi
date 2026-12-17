import React, { useMemo } from 'react';

export type ForecastValueKind = 'realized' | 'forecast';

export interface ForecastAssumption {
  rate: string;
  schedule: string;
  pause: string;
  asset: string;
}

export interface ForecastScenario {
  label: string;
  /** Exact base units as a decimal string; never a float. */
  amountBaseUnits: string;
  kind: ForecastValueKind;
}

export interface CashFlowForecast {
  asOfLedger: number;
  assumptions: ForecastAssumption;
  realizedBaseUnits: string;
  scenarios: ForecastScenario[];
}

export interface CashFlowCalendarProps {
  forecast: CashFlowForecast;
  /** Documented display boundary: converts base units to a display string. */
  formatBaseUnits?: (baseUnits: string) => string;
}

const defaultFormatBaseUnits = (baseUnits: string): string => baseUnits;

export const CashFlowCalendar: React.FC<CashFlowCalendarProps> = ({
  forecast,
  formatBaseUnits = defaultFormatBaseUnits,
}) => {
  const { asOfLedger, assumptions, realizedBaseUnits, scenarios } = forecast;

  const boundedScenarios = useMemo(
    () => scenarios.filter((s) => s.kind === 'forecast'),
    [scenarios],
  );

  return (
    <section className="cash-flow-calendar" aria-label="Cash-flow calendar">
      <header className="cash-flow-calendar__header">
        <h2>Cash-flow calendar</h2>
        <p className="cash-flow-calendar__checkpoint">
          As of ledger checkpoint: <strong>{asOfLedger}</strong>
        </p>
      </header>

      <div className="cash-flow-calendar__realized">
        <span className="badge badge--realized">Realized</span>
        <span className="cash-flow-calendar__amount">
          {formatBaseUnits(realizedBaseUnits)}
        </span>
      </div>

      <div className="cash-flow-calendar__assumptions">
        <h3>Projection assumptions</h3>
        <dl>
          <dt>Rate</dt>
          <dd>{assumptions.rate}</dd>
          <dt>Schedule</dt>
          <dd>{assumptions.schedule}</dd>
          <dt>Pause</dt>
          <dd>{assumptions.pause}</dd>
          <dt>Asset</dt>
          <dd>{assumptions.asset}</dd>
        </dl>
      </div>

      <div className="cash-flow-calendar__scenarios">
        <h3>Forecast scenarios (bounded, not guaranteed)</h3>
        <ul>
          {boundedScenarios.map((scenario) => (
            <li key={scenario.label} className="cash-flow-calendar__scenario">
              <span className="badge badge--forecast">Forecast</span>
              <span className="cash-flow-calendar__scenario-label">
                {scenario.label}
              </span>
              <span className="cash-flow-calendar__amount">
                {formatBaseUnits(scenario.amountBaseUnits)}
              </span>
            </li>
          ))}
        </ul>
        <p className="cash-flow-calendar__disclaimer">
          Forecast values are model outputs based on the assumptions above and
          are not on-chain balances or settlement guarantees.
        </p>
      </div>
    </section>
  );
};

export default CashFlowCalendar;
