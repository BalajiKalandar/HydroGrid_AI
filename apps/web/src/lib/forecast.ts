/** B2 forecast helpers: ordering exactly as the engine ranks (lexicographic minimum of ranking_key), chart series. */
import type { v1 } from '@hydrogrid/contracts';
import { istShort } from './format.ts';

export type Forecast = v1.ForecastResult;
export type Candidate = Forecast['candidates'][number];
export type Objective = v1.ForecastResult['recommendation']['objective'];
export const OBJECTIVES: { id: Objective; label: string; hint: string }[] = [
  { id: 'balanced', label: 'Balanced', hint: 'shortage and spill first, then a balanced penalty' },
  { id: 'water_security', label: 'Water security', hint: 'shortage and spill first, then end-of-horizon storage' },
  { id: 'grid_exchange', label: 'Grid exchange', hint: 'shortage and spill first, then net import' },
];
export const RANKING_LABEL: Record<string, string> = {
  essential_water_shortfall_m3: 'essential water shortfall', essential_electricity_unserved_wh: 'essential electricity unserved',
  total_water_shortfall_m3: 'total water shortfall', total_electricity_unserved_wh: 'total electricity unserved',
  total_spill_m3: 'total spill', objective_penalty: 'objective penalty',
};

const lex = (a: number[], b: number[]) => { for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };

/** Feasible candidates by engine ranking key (ties share a rank), then rejected candidates. */
export function rankCandidates(candidates: Candidate[]): (Candidate & { rank: number | null; tied: boolean })[] {
  const feasible = candidates.filter(c => c.feasible && c.ranking_key).sort((a, b) => lex(a.ranking_key!, b.ranking_key!));
  const ranked = feasible.map((c, i) => {
    const first = feasible.findIndex(o => lex(o.ranking_key!, c.ranking_key!) === 0);
    const tied = feasible.filter(o => lex(o.ranking_key!, c.ranking_key!) === 0).length > 1;
    return { ...c, rank: first + 1, tied, _i: i };
  }).map(({ _i, ...c }) => c);
  return [...ranked, ...candidates.filter(c => !c.feasible).map(c => ({ ...c, rank: null, tied: false }))];
}

export function forecastSeries(f: Forecast) {
  const p = f.points;
  return {
    labels: p.map(x => istShort(x.timestamp_utc)),
    upperMcm: p.map(x => x.upper_storage_m3 / 1e6), lowerMcm: p.map(x => x.lower_storage_m3 / 1e6),
    hydroMw: p.map(x => x.hydro_generation_w / 1e6), solarMw: p.map(x => x.solar_generation_w / 1e6),
    demandMw: p.map(x => x.electricity_demand_w / 1e6), pumpMw: p.map(x => x.pump_power_w / 1e6),
    inflowM3s: p.map(x => x.inflow_m3_s), waterDemandM3s: p.map(x => x.water_demand_m3_s),
  };
}

/** The forecast needs 24 completed hours: cutoff step index 23 (hour 24) or later. */
export const FORECAST_MIN_STEP = 23;
