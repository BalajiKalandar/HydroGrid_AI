import type { Step } from './types.ts';

export type Status = 'normal' | 'warning' | 'overload' | 'off' | 'fault';
export const CONSUMERS = ['residential', 'commercial', 'industrial', 'agricultural'] as const;
const WARNING = 0.8;

export function loadingStatus(fraction: number, available = true): Status {
  if (!available) return 'fault';
  if (fraction >= 1 - 1e-9) return 'overload';
  if (fraction >= WARNING) return 'warning';
  return fraction > 0 ? 'normal' : 'off';
}

const unitStatus = (s: string): Status => (s === 'faulted' ? 'fault' : s === 'running' ? 'normal' : 'off');

/**
 * Values for the representative single-line diagram at one step. This mirrors the engine's
 * simplified active-power balance; it is not an AC load-flow result (no voltages or reactive power).
 */
/** Plant-side 11 kV loads on BUS001 (DR-001 added distribution and irrigation pumping). */
export const PLANT_11KV = ['return_pump', 'water_infrastructure', 'water_distribution_pumping', 'irrigation_pumping', 'station_auxiliary'] as const;
/** The same without the return pumps, which the diagram draws separately. */
export const PLANT_AUX = PLANT_11KV.filter(k => k !== 'return_pump');

export function singleLineState(step: Step) {
  const events = step.active_events ?? [];
  const outage = (code: string) => events.some(e => e.event_type === 'transformer_outage' && e.target_asset_code === code);
  const gridOutage = events.some(e => e.event_type === 'grid_outage');
  const served = step.load_served_w;
  const uses11kv = PLANT_11KV.reduce((a, k) => a + (served[k] ?? 0), 0);
  const distLoading = step.distribution_transformer_loading_fraction;
  return {
    gridOutage,
    generators: step.hydro_unit_power_w.map((_, i) => ({ code: `HG001-P2-GEN00${i + 1}`, label: `G${i + 1}`, power_w: step.hydro_unit_power_w[i] ?? 0,
      status: unitStatus(step.hydro_unit_status[i] ?? 'standby') })),
    solar: { code: 'HG001-P2-SPP001', power_w: step.solar_ac_w, clipped_w: step.solar_clipped_w, status: (step.solar_ac_w > 0 ? 'normal' : 'off') as Status },
    pumps: step.pump_unit_power_w.map((_, i) => ({ code: `HG001-P4-PMP00${i + 1}`, label: `P${i + 1}`, power_w: step.pump_unit_power_w[i] ?? 0,
      status: unitStatus(step.pump_unit_status[i] ?? 'standby') })),
    bus11: { local_uses_w: uses11kv, to_33kv_w: step.generation_used_w - uses11kv },
    mainTransformer: { code: 'HG001-P3-TRF001', loading: step.main_transformer_loading_fraction,
      status: gridOutage ? 'off' as Status : loadingStatus(step.main_transformer_loading_fraction) },
    pcc: { code: 'HG001-P3-GRD001', import_w: step.import_w, export_w: step.export_w,
      direction: step.import_w > 0 ? 'import' : step.export_w > 0 ? 'export' : 'none',
      status: (gridOutage ? 'fault' : 'normal') as Status },
    distribution: ['HG001-P3-TRF002', 'HG001-P3-TRF003'].map((code, i) => {
      const available = !outage(code);
      return { code, label: `T${i + 2}`, available, loading: available ? distLoading : 0, status: loadingStatus(distLoading, available) };
    }),
    consumers: CONSUMERS.map(category => {
      const unserved = step.load_unserved_w[category] ?? 0;
      return { category, served_w: served[category] ?? 0, unserved_w: unserved, status: (unserved > 1e-6 ? 'overload' : 'normal') as Status };
    }),
    losses_w: step.losses_w,
  };
}
export type SingleLineState = ReturnType<typeof singleLineState>;

export const STATUS_COLOR: Record<Status, string> = {
  normal: '#22c55e', warning: '#fbb315', overload: '#ef4444', off: '#6f8296', fault: '#ef4444',
};
