import type { AssetFeature, Step } from './types.ts';
import { ENTITY, PHASE_COLOR, STATUS } from './palette.ts';

export { PHASE_COLOR };
export const PHASE_NAME: Record<number, string> = { 1: 'Watershed', 2: 'Generation', 3: 'Grid', 4: 'Water' };
const IDLE = '#4b5d70';
const RED = STATUS.crit;
/** Fallback only when the registry has no capacity_m3 for a reservoir. */
const DEFAULT_CAPACITY_M3: Record<string, number> = { 'HG001-P1-RES001': 1e8, 'HG001-P1-RES002': 1e7 };
export const WATER_FLOW = '#22d3ee';
export const POWER_FLOW = '#fde047';

export interface Style { color: string; alpha: number; width: number; label?: string; alert?: boolean; fill?: number }

const num = (f: AssetFeature, key: string) => {
  const v = f.properties.design_parameters[key];
  return typeof v === 'number' ? v : undefined;
};

/** Static style by phase and asset type (no run selected). */
export function baseStyle(f: AssetFeature): Style {
  const { asset_type, phase_id } = f.properties;
  if (asset_type === 'catchment') return { color: '#16a34a', alpha: 0.1, width: 1 };
  if (asset_type === 'reservoir') return { color: '#1d6fd1', alpha: 0.55, width: 2 };
  if (asset_type === 'consumer') return { color: PHASE_COLOR[4], alpha: 0.16, width: 1 };
  if (asset_type === 'solar') return { color: ENTITY.solar, alpha: 0.35, width: 1 };
  return { color: PHASE_COLOR[phase_id] ?? IDLE, alpha: 0.9, width: 3 };
}

/** Run-state overlay at the selected step: storage, flows, solar output, faults, alarms and PCC direction. */
export function stateStyle(f: AssetFeature, step: Step | undefined, alarms: { category: string; asset_code: string }[] = []): Style {
  const base = baseStyle(f);
  if (!step) return base;
  const code = f.properties.asset_code;
  const events = step.active_events ?? [];
  const faulted = (target: string, type: string) => events.some(e => e.event_type === type && e.target_asset_code === target);
  switch (code) {
    case 'HG001-P1-RES001': {
      const fill = Math.min(1, step.upper_storage_end_m3 / (num(f, 'capacity_m3') ?? DEFAULT_CAPACITY_M3[code]));
      return { ...base, alpha: 0.2 + 0.6 * fill, fill, label: `Upper ${(step.upper_storage_end_m3 / 1e6).toFixed(1)} MCM`, alert: step.upper_spill_m3 > 0 };
    }
    case 'HG001-P1-RES002': {
      const fill = Math.min(1, step.lower_storage_end_m3 / (num(f, 'capacity_m3') ?? DEFAULT_CAPACITY_M3[code]));
      return { ...base, alpha: 0.2 + 0.6 * fill, fill, label: `Lower ${(step.lower_storage_end_m3 / 1e6).toFixed(2)} MCM`, alert: step.lower_spill_m3 > 0 };
    }
    case 'HG001-P1-PST001':
      return step.hydro_flow_m3_s > 0
        ? { color: ENTITY.hydro, alpha: 1, width: 3 + 6 * step.hydro_flow_m3_s / (num(f, 'max_flow_m3_s') ?? 30), label: `Turbine ${step.hydro_flow_m3_s.toFixed(1)} m³/s` }
        : { ...base, color: IDLE, width: 2 };
    case 'HG001-P4-RPL001':
      return step.pump_flow_m3_s > 0
        ? { color: ENTITY.pump, alpha: 1, width: 3 + 6 * step.pump_flow_m3_s / (num(f, 'max_flow_m3_s') ?? 20), label: `Return ${step.pump_flow_m3_s.toFixed(1)} m³/s` }
        : { ...base, color: IDLE, width: 2 };
    case 'HG001-P3-GRD001':
      if (events.some(e => e.event_type === 'grid_outage')) return { ...base, color: RED, alert: true, label: 'Grid outage' };
      return step.import_w > 0 ? { ...base, color: ENTITY.import, label: `Import ${(step.import_w / 1e6).toFixed(1)} MW` }
        : { ...base, color: ENTITY.export, label: `Export ${(step.export_w / 1e6).toFixed(1)} MW` };
  }
  // DR-002 service tanks: fill by level; highlighted while releasing (pumping power short), alert at the reserve.
  if (/HG001-P4-SRV00\d/.test(code)) {
    const svc = code.endsWith('005') ? 'industrial' : 'municipal';
    const t = (step as { service_storage?: Record<string, { end_m3: number; capacity_m3: number; release_m3: number; reserve_m3: number }> }).service_storage?.[svc];
    if (t) {
      const fill = Math.min(1, t.end_m3 / t.capacity_m3);
      const atReserve = t.release_m3 > 0 && t.end_m3 <= t.reserve_m3 + 1e-6;
      return { ...base, alpha: 0.2 + 0.6 * fill, fill, alert: atReserve,
        label: `${t.release_m3 > 0 ? 'Supplying from tank' : 'Tank'} ${Math.round(fill * 100)} %` };
    }
  }
  const alarm = alarms.find(a => a.asset_code === code);
  if (alarm) return { ...base, color: RED, alpha: Math.max(base.alpha, 0.5), alert: true, label: alarm.category === 'leak' ? 'Leak alarm' : 'Alarm' };
  if (f.properties.asset_type === 'turbine' && faulted(code, 'turbine_trip')) return { ...base, color: RED, alert: true, label: 'Tripped' };
  if (f.properties.asset_type === 'pump' && faulted(code, 'pump_trip')) return { ...base, color: RED, alert: true, label: 'Tripped' };
  if (f.properties.asset_type === 'transformer' && faulted(code, 'transformer_outage')) return { ...base, color: RED, alert: true, label: 'Out of service' };
  if (f.properties.asset_type === 'solar' && /FPV0\d\d/.test(code)) {
    const ac = step.solar_block_ac_w[Number(code.slice(-3)) - 1] ?? 0;
    const fill = Math.min(1, ac / (num(f, 'ac_capacity_w') ?? 8e5));
    return { ...base, alpha: 0.15 + 0.7 * fill, fill };
  }
  return base;
}
