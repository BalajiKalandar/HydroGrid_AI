import type { Kpis, Mode } from './types.ts';
import { m3, mcm, mwh, MODE_LABEL, pct, signedMwh } from './format.ts';

export interface ModeResult { dispatch_mode: Mode; kpis: Kpis }

/**
 * Deterministic, evidence-only explanation of a mode comparison (no LLM). Every sentence is computed
 * from persisted KPIs; it never claims more than the numbers show.
 */
export function comparisonNarrative(runs: ModeResult[]): string[] {
  if (runs.length < 2) return [];
  const label = (r: ModeResult) => MODE_LABEL[r.dispatch_mode];
  const lines: string[] = [];
  for (const r of runs) {
    const k = r.kpis;
    if (k.pumped_from_lower_m3 > 0) {
      lines.push(`${label(r)} pumped ${m3(k.pumped_from_lower_m3)} uphill using ${mwh(k.return_pump_consumption_wh)}; that water can regenerate about `
        + `${mwh(k.recoverable_from_pumped_water_wh)} (${pct(k.recoverable_from_pumped_water_wh / k.return_pump_consumption_wh, 0)} of the energy used).`);
    }
  }
  const byExport = [...runs].sort((a, b) => b.kpis.net_export_wh - a.kpis.net_export_wh);
  const best = byExport[0], worst = byExport[byExport.length - 1];
  if (best.kpis.net_export_wh !== worst.kpis.net_export_wh) {
    lines.push(`${label(best)} has the strongest grid position (${signedMwh(best.kpis.net_export_wh)} net), `
      + `${mwh(best.kpis.net_export_wh - worst.kpis.net_export_wh)} better than ${label(worst)} (${signedMwh(worst.kpis.net_export_wh)}).`);
  }
  const byStorage = [...runs].sort((a, b) => b.kpis.upper_final_m3 - a.kpis.upper_final_m3);
  const wettest = byStorage[0], driest = byStorage[byStorage.length - 1];
  if (wettest.kpis.upper_final_m3 - driest.kpis.upper_final_m3 > 1) {
    lines.push(`${label(wettest)} ends with ${mcm(wettest.kpis.upper_final_m3 - driest.kpis.upper_final_m3)} more water in the upper reservoir than ${label(driest)}.`);
  }
  for (const r of runs) {
    if (r.kpis.unserved_electricity_wh > 0.5) lines.push(`${label(r)} left ${mwh(r.kpis.unserved_electricity_wh)} of electrical load unserved.`);
    if (r.kpis.water_shortfall_m3 > 0) lines.push(`${label(r)} recorded a water supply shortfall of ${m3(r.kpis.water_shortfall_m3)}.`);
    if (r.kpis.upper_spill_m3 + r.kpis.lower_spill_downstream_m3 > 0) {
      lines.push(`${label(r)} spilled ${m3(r.kpis.upper_spill_m3 + r.kpis.lower_spill_downstream_m3)} (upper to lower, plus lower overflow downstream).`);
    }
  }
  if (runs.some(r => r.kpis.pumped_from_lower_m3 > 0)) {
    lines.push('Recirculation stores water, not free energy: every pumped cubic metre costs more energy than it can return, so external energy is always required.');
  }
  return lines;
}
