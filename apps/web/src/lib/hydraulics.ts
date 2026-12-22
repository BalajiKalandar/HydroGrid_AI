/**
 * B3b steady-state hydraulic verification (opt-in per run, WNTR). Reads the engine's per-step `hydraulic` record and
 * the run summary `summary.hydraulic`; limits and network metadata come read-only from the configuration the engine
 * uses (data/synthetic). The check reports breaches and pumping-energy differences; it never changes the supply ledger.
 */
import caseConfig from '../../../../data/synthetic/case.json' with { type: 'json' };
import network from '../../../../data/synthetic/config/water_network.json' with { type: 'json' };
import type { v1 } from '@hydrogrid/contracts';
import type { RunDetail, Step } from './types.ts';

export interface HydIssue { element: string; kind: string; value: number; limit: number }
export interface HydService { requested_m3_s: number; delivered_m3_s: number; leak_m3_s: number; pressure_m: number }
export interface HydMain { flow_m3_s: number; velocity_m_s: number; required_lift_m: number; gravity_pressure_m: number; pumping_power_w: number }
export interface HydStep {
  solver: string; status: string; service: Record<string, HydService>; transmission: Record<string, HydMain>;
  violations: HydIssue[]; warnings: HydIssue[]; pumping_power_w: number;
  /** Since DR-001; `simplified_pumping_power_w` / `delta_vs_simplified` are deprecated aliases kept for older runs. */
  engine_pumping_power_w?: number; simplified_pumping_power_w?: number;
  max_velocity_m_s: number; min_service_pressure_m: number | null; max_service_pressure_m: number | null;
  lower_source_head_m: number; continuity_residual_m3_s: number;
  delta_vs_engine?: { pumping_power_w: number; service_delivered_m3: number; leakage_m3: number };
  delta_vs_simplified?: { pumping_power_w: number; service_delivered_m3: number; leakage_m3: number };
}
export type HydSummary = v1.HydraulicSummary;

export const HYD_LIMITS = {
  pressureMinM: caseConfig.water.pressure_min_m,
  pressureMaxM: caseConfig.water.pressure_max_m,
  velocityWarningMs: network.limits.velocity_warning_m_s,
} as const;
export const HYD_NETWORK_STATUS: string = network.status;
/** The engine's provisional distribution-pumping assumption (case.json `provisional`), used for the ledger comparison. */
export const SURROGATE = { headM: caseConfig.provisional.distribution_head_m, efficiency: caseConfig.provisional.distribution_efficiency } as const;

export type Stage = 'raw' | 'treated' | 'irrigation';
export const STAGE_LABEL: Record<Stage, string> = {
  raw: 'Raw water: lower reservoir → treatment', treated: 'Treated water: plants → service tanks', irrigation: 'Irrigation: lower reservoir → farm zones',
};
export const STAGE_ORDER: Stage[] = ['raw', 'treated', 'irrigation'];

const destinations = network.transmission.destinations as Record<string, { source: string; flow: string; elevation_m: number; length_m: number; diameter_m: number; required_residual_m: number }>;
/** Registry asset code for a network element (`WTP001_IN` → `HG001-P4-WTP001`). */
export const assetCodeOf = (element: string) => (/^[A-Z]{3}\d{3}/.test(element) ? `HG001-P4-${element.slice(0, 6)}` : null);

/** Pumped mains in config order with their stage (from source and flow in the engine configuration). */
export const HYD_MAINS: { id: string; stage: Stage; source: string; elevationM: number; lengthM: number; diameterM: number; residualM: number; assetCode: string | null }[] =
  Object.entries(destinations).map(([id, d]) => ({
    id, stage: d.source !== 'RES002' ? 'treated' : d.flow.startsWith('agricultural') ? 'irrigation' : 'raw',
    source: d.source, elevationM: d.elevation_m, lengthM: d.length_m, diameterM: d.diameter_m, residualM: d.required_residual_m, assetCode: assetCodeOf(id),
  }));
export const HYD_ZONES: { id: string; elevationM: number; assetCode: string | null }[] =
  Object.entries(network.distribution.service_nodes as Record<string, { elevation_m: number }>).map(([id, n]) => ({ id, elevationM: n.elevation_m, assetCode: assetCodeOf(id) }));

/** Engine pumping power for the hour (W), preferring the DR-001 name. */
export const enginePumpingW = (h: HydStep) => h.engine_pumping_power_w ?? h.simplified_pumping_power_w ?? 0;
export const deltaVsEngine = (h: HydStep) => h.delta_vs_engine ?? h.delta_vs_simplified ?? { pumping_power_w: 0, service_delivered_m3: 0, leakage_m3: 0 };
/** Run-level engine pumping energy (Wh) and how the engine computed it: dynamic lift (DR-001) or the old fixed surrogate. */
export function enginePumping(summary: HydSummary): { wh: number; basis: string; label: string; dynamic: boolean } {
  return summary.engine_pumping_wh !== undefined
    ? { wh: summary.engine_pumping_wh, basis: 'engine pumping (dynamic lift)', label: 'Engine pumping (dynamic lift)', dynamic: true }
    : { wh: summary.simplified_pumping_wh, basis: `engine ledger (${SURROGATE.headM} m surrogate, run before DR-001)`,
        label: `Engine ledger (${SURROGATE.headM} m surrogate)`, dynamic: false };
}

export const hydOf = (step: Step | undefined): HydStep | undefined => (step as (Step & { hydraulic?: HydStep }) | undefined)?.hydraulic;
export const hydSummaryOf = (run: RunDetail | undefined): HydSummary | undefined => run?.summary?.hydraulic;

export type Band = 'ok' | 'warning' | 'violation' | 'idle';
export function pressureBand(pressureM: number | undefined, service?: HydService): Band {
  if (pressureM === undefined || !Number.isFinite(pressureM)) return 'idle';
  if (service && service.requested_m3_s <= 0 && service.leak_m3_s <= 0) return 'idle'; // the engine skips idle nodes
  return pressureM < HYD_LIMITS.pressureMinM || pressureM > HYD_LIMITS.pressureMaxM ? 'violation' : 'ok';
}
export const velocityBand = (v: number | undefined): Band => (v === undefined ? 'idle' : v > HYD_LIMITS.velocityWarningMs ? 'warning' : 'ok');

const KIND_LABEL: Record<string, string> = {
  underpressure: 'pressure below minimum', overpressure: 'pressure above maximum', pressure_deficient_delivery: 'delivery reduced by low pressure',
  pumping_power_not_served: 'pumping power not served', velocity_warning: 'velocity above warning',
};
export const hydIssueKind = (kind: string) => KIND_LABEL[kind] ?? kind.replace(/_/g, ' ');

/** Required pumping power per stage for one hour (W), from the per-main results. */
export function stagePower(h: HydStep): Record<Stage, number> {
  const out: Record<Stage, number> = { raw: 0, treated: 0, irrigation: 0 };
  for (const m of HYD_MAINS) out[m.stage] += h.transmission[m.id]?.pumping_power_w ?? 0;
  return out;
}

/** Chart series over the run (kW, m); null where a step carries no hydraulic record. */
export function hydSeries(steps: Step[]) {
  const col = (f: (h: HydStep) => number | null) => steps.map(s => { const h = hydOf(s); return h ? f(h) : null; });
  return {
    minPressure: col(h => h.min_service_pressure_m), maxPressure: col(h => h.max_service_pressure_m),
    stageKw: Object.fromEntries(STAGE_ORDER.map(st => [st, col(h => stagePower(h)[st] / 1e3)])) as Record<Stage, (number | null)[]>,
    engineKw: col(h => enginePumpingW(h) / 1e3),
    maxVelocity: col(h => h.max_velocity_m_s),
  };
}
