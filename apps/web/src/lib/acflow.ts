/**
 * B3 AC load-flow verification (opt-in per run). Everything here reads the engine's per-step `ac` record and the
 * run summary `electrical_ac`; limits and element names come read-only from the same synthetic configuration the
 * engine uses (data/synthetic). The AC result reports breaches; it never changes the dispatch ledger.
 */
import caseConfig from '../../../../data/synthetic/case.json' with { type: 'json' };
import network from '../../../../data/synthetic/config/electrical_network.json' with { type: 'json' };
import type { v1 } from '@hydrogrid/contracts';
import type { RunDetail, Step } from './types.ts';

export interface AcIssue { element: string; kind: string; value: number; limit: number }
export interface AcStep {
  status: 'solved' | 'de_energised_grid_outage'; solver: string; tie_closed: boolean; transformers_out_of_service: string[];
  pcc_active_w: number; pcc_reactive_var: number; import_w: number; export_w: number; losses_w: number; reactive_losses_var: number;
  bus_voltage_pu: Record<string, number>; line_loading_fraction: Record<string, number>; transformer_loading_fraction: Record<string, number>;
  min_voltage_pu: number | null; max_voltage_pu: number | null; violations: AcIssue[]; warnings: AcIssue[];
  residual_active_w: number; residual_reactive_var: number; delta_vs_simplified: { losses_w: number; pcc_active_w: number };
}
export type AcSummary = v1.AcSummary;

/** Grid limits used by the engine's AC checks (case.json `grid`). */
export const AC_LIMITS = {
  voltageMinPu: caseConfig.grid.voltage_min_pu,
  voltageMaxPu: caseConfig.grid.voltage_max_pu,
  loadingWarning: caseConfig.grid.loading_warning_fraction,
  loadingLimit: caseConfig.grid.loading_limit_fraction,
} as const;

export const NETWORK_STATUS: string = network.status;

/** Buses in network order with the configuration's own description; internal nodes have no registry asset. */
export const AC_BUSES: { id: string; kv: number; label: string; assetCode: string | null }[] = [
  ...network.buses.map(b => ({ id: b.id, kv: b.vn_kv, label: b.note.split(':')[0].split(';')[0], assetCode: b.asset_code })),
  ...network.transformer_hv_terminals.map(b => ({ id: b.id, kv: b.vn_kv, label: b.note.replace('Provisional internal node: ', ''), assetCode: null })),
];
export const AC_BRANCHES: { id: string; kind: 'line' | 'transformer'; label: string; assetCode: string | null }[] = [
  ...network.transformers.map(t => ({ id: t.id, kind: 'transformer' as const, label: `${t.id} · ${t.sn_mva} MVA ${t.vn_hv_kv}/${t.vn_lv_kv} kV`, assetCode: t.asset_code })),
  ...network.lines.map(l => ({ id: l.id, kind: 'line' as const, label: `${l.id.replace('-', ' → ')} · ${l.length_km.toFixed(2)} km`, assetCode: null })),
];

export const acOf = (step: Step | undefined): AcStep | undefined => (step as (Step & { ac?: AcStep }) | undefined)?.ac;
export const acSummaryOf = (run: RunDetail | undefined): AcSummary | undefined => run?.summary?.electrical_ac;

export type Band = 'ok' | 'warning' | 'violation' | 'off';
export function voltageBand(pu: number | undefined): Band {
  if (pu === undefined || !Number.isFinite(pu)) return 'off';
  return pu < AC_LIMITS.voltageMinPu || pu > AC_LIMITS.voltageMaxPu ? 'violation' : 'ok';
}
export function loadingBand(fraction: number | undefined): Band {
  if (fraction === undefined || !Number.isFinite(fraction)) return 'off';
  return fraction > AC_LIMITS.loadingLimit ? 'violation' : fraction >= AC_LIMITS.loadingWarning ? 'warning' : 'ok';
}

const KIND_LABEL: Record<string, string> = {
  undervoltage: 'under-voltage', overvoltage: 'over-voltage', line_overload: 'line overload', transformer_overload: 'transformer overload',
  line_loading_warning: 'line loading ≥ warning', transformer_loading_warning: 'transformer loading ≥ warning',
  import_limit: 'import above limit', export_limit: 'export above limit',
};
export const issueKind = (kind: string) => KIND_LABEL[kind] ?? kind.replace(/_/g, ' ');

/** Chart series over the run (per-unit, fractions and MW); null where the network was de-energised. */
export function acSeries(steps: Step[]) {
  const col = (f: (a: AcStep) => number | null) => steps.map(s => { const a = acOf(s); return a && a.status === 'solved' ? f(a) : null; });
  const max = (r: Record<string, number>) => Math.max(...Object.values(r));
  return {
    minV: col(a => a.min_voltage_pu), maxV: col(a => a.max_voltage_pu),
    maxLine: col(a => max(a.line_loading_fraction)), maxTrf: col(a => max(a.transformer_loading_fraction)),
    acLossesMw: steps.map(s => (acOf(s)?.losses_w ?? 0) / 1e6),
    simplifiedLossesMw: steps.map(s => s.losses_w / 1e6),
    issues: steps.map(s => (acOf(s)?.violations.length ?? 0) > 0 ? 'violation' : (acOf(s)?.warnings.length ?? 0) > 0 ? 'warning' : 'ok'),
  };
}
