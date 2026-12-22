import type { AssetFeature, Step } from './types.ts';

export const PHASE_COLOR: Record<number, string> = { 1: '#2563eb', 2: '#d97706', 3: '#7c3aed', 4: '#0d9488' };
export const PHASE_NAME: Record<number, string> = { 1: 'Watershed', 2: 'Generation', 3: 'Grid', 4: 'Water' };
const GREY = '#94a3b8';
const RED = '#dc2626';
const UPPER_FULL_M3 = 1e8;
const LOWER_FULL_M3 = 1e7;

export interface Style { color: string; alpha: number; width: number; label?: string; alert?: boolean }

/** Static style by phase and asset type (no run selected). */
export function baseStyle(f: AssetFeature): Style {
  const { asset_type, phase_id } = f.properties;
  if (asset_type === 'catchment') return { color: '#16a34a', alpha: 0.12, width: 1 };
  if (asset_type === 'reservoir') return { color: '#1d4ed8', alpha: 0.55, width: 2 };
  if (asset_type === 'consumer') return { color: PHASE_COLOR[4], alpha: 0.25, width: 1 };
  if (asset_type === 'solar') return { color: '#f59e0b', alpha: 0.8, width: 1 };
  return { color: PHASE_COLOR[phase_id] ?? GREY, alpha: 0.9, width: 3 };
}

/** Run-state overlay at the selected step: storage, flows, faults, leak and PCC direction. */
export function stateStyle(f: AssetFeature, step: Step | undefined, alarms: { category: string; asset_code: string }[] = []): Style {
  const base = baseStyle(f);
  if (!step) return base;
  const code = f.properties.asset_code;
  const events = step.active_events ?? [];
  const faulted = (target: string, type: string) => events.some(e => e.event_type === type && e.target_asset_code === target);
  switch (code) {
    case 'HG001-P1-RES001':
      return { ...base, alpha: 0.2 + 0.6 * Math.min(1, step.upper_storage_end_m3 / UPPER_FULL_M3),
        label: `Upper ${(step.upper_storage_end_m3 / 1e6).toFixed(1)} MCM` };
    case 'HG001-P1-RES002':
      return { ...base, alpha: 0.2 + 0.6 * Math.min(1, step.lower_storage_end_m3 / LOWER_FULL_M3),
        label: `Lower ${(step.lower_storage_end_m3 / 1e6).toFixed(2)} MCM`, alert: step.lower_spill_m3 > 0 };
    case 'HG001-P1-PST001':
      return step.hydro_flow_m3_s > 0
        ? { color: '#06b6d4', alpha: 1, width: 3 + 6 * step.hydro_flow_m3_s / 30, label: `Turbine ${step.hydro_flow_m3_s.toFixed(1)} m³/s` }
        : { ...base, color: GREY, width: 2 };
    case 'HG001-P4-RPL001':
      return step.pump_flow_m3_s > 0
        ? { color: '#ea580c', alpha: 1, width: 3 + 6 * step.pump_flow_m3_s / 20, label: `Return ${step.pump_flow_m3_s.toFixed(1)} m³/s` }
        : { ...base, color: GREY, width: 2 };
    case 'HG001-P3-GRD001':
      if (events.some(e => e.event_type === 'grid_outage')) return { ...base, color: RED, alert: true, label: 'Grid outage' };
      return step.import_w > 0 ? { ...base, color: '#d97706', label: `Import ${(step.import_w / 1e6).toFixed(1)} MW` }
        : { ...base, color: '#059669', label: `Export ${(step.export_w / 1e6).toFixed(1)} MW` };
  }
  const alarm = alarms.find(a => a.asset_code === code);
  if (alarm) return { ...base, color: RED, alpha: Math.max(base.alpha, 0.5), alert: true, label: alarm.category === 'leak' ? 'Leak alarm' : 'Alarm' };
  if (f.properties.asset_type === 'turbine' && faulted(code, 'turbine_trip')) return { ...base, color: RED, alert: true, label: 'Tripped' };
  if (f.properties.asset_type === 'pump' && faulted(code, 'pump_trip')) return { ...base, color: RED, alert: true, label: 'Tripped' };
  if (f.properties.asset_type === 'transformer' && faulted(code, 'transformer_outage')) return { ...base, color: RED, alert: true, label: 'Out of service' };
  return base;
}
