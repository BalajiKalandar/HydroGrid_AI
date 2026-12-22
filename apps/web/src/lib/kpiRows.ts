import { m3, mcm, mwh, pct, signedMwh } from './format.ts';
import type { Kpis } from './types.ts';

export const signed = (format: (v: number) => string) => (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${format(Math.abs(v))}`;
export type KpiRow = { label: string; value: (k: Kpis) => number; format: (v: number) => string; deltaFormat: (v: number) => string };
const row = (label: string, value: (k: Kpis) => number, format: (v: number) => string, deltaFormat = signed(format)): KpiRow => ({ label, value, format, deltaFormat });

/** Persisted run KPIs shown in comparisons, with display and delta formats. */
export const KPI_ROWS: KpiRow[] = [
  row('Net grid exchange (+export / −import)', k => k.net_export_wh, signedMwh, signed(v => mwh(v))),
  row('Import', k => k.import_wh, v => mwh(v)), row('Export', k => k.export_wh, v => mwh(v)),
  row('Hydro generation', k => k.hydro_generation_wh, v => mwh(v)), row('Solar generation', k => k.solar_generation_wh, v => mwh(v)),
  row('Return pump energy', k => k.return_pump_consumption_wh, v => mwh(v)),
  row('Water pumped to upper', k => k.pumped_from_lower_m3, m3),
  row('Recoverable from pumped water (est.)', k => k.recoverable_from_pumped_water_wh, v => mwh(v)),
  row('Upper storage at end', k => k.upper_final_m3, v => mcm(v)), row('Lower storage at end', k => k.lower_final_m3, v => mcm(v)),
  row('Electricity served', k => k.electrical_demand_fulfilment, v => pct(v), signed(v => `${(v * 100).toFixed(1)} pp`)),
  row('Water demand met', k => k.water_demand_fulfilment, v => pct(v), signed(v => `${(v * 100).toFixed(1)} pp`)),
  row('Water shortfall', k => k.water_shortfall_m3, m3),
  row('Unserved electricity', k => k.unserved_electricity_wh, v => mwh(v, 2)),
  row('Spill (upper + lower overflow)', k => k.upper_spill_m3 + k.lower_spill_downstream_m3, m3),
];
