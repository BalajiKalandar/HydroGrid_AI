/** Human-readable engine reasons/flags, grouped by owning phase for Decision Support tabs. */
export type PhaseId = 1 | 2 | 3 | 4;

const TEXT: Record<string, [PhaseId, string]> = {
  upper_controlled_release_at_or_above_normal_max: [1, 'Upper reservoir at/above 90 MCM: controlled release overrides the dispatch mode.'],
  upper_at_minimum_no_turbine_release: [1, 'Upper reservoir at minimum storage: no turbine release.'],
  upper_conservation_turbine_only_to_avoid_unserved_load: [1, 'Upper below 20 MCM: turbines run only to avoid unserved load.'],
  upper_spill_to_lower_via_transit: [1, 'Upper spill routed to the lower reservoir (arrives next hour).'],
  lower_high_discretionary_release_restricted: [1, 'Lower reservoir high: discretionary upstream release restricted.'],
  lower_overflow_to_downstream_sink: [1, 'Lower reservoir full: overflow recorded to the downstream sink.'],
  storage_above_seasonal_target_release_for_export: [2, 'Upper storage above seasonal target: hydro released for export.'],
  hydro_capacity_limited: [2, 'Hydro output limited by unit ratings, volume or head envelope.'],
  net_head_outside_turbine_envelope: [2, 'Net head outside the turbine operating envelope: no generation.'],
  no_turbine_available: [2, 'No turbine available (fault).'],
  solar_curtailed_export_limit: [2, 'Solar curtailed: export limit reached.'],
  hydro_energy_curtailed_water_released: [2, 'Warning: hydro energy curtailed while water was released.'],
  simultaneous_hydro_and_pump: [2, 'Warning: turbines and pumps ran in the same hour (energy cycling).'],
  grid_outage_safe_shutdown_no_islanding: [3, 'Grid outage: generation and pumps shut down safely (no islanding).'],
  unserved_electrical_load_recorded: [3, 'Unserved electrical load recorded.'],
  distribution_transformer_capacity_load_shed: [3, 'Distribution transformer capacity exceeded: load shed by priority.'],
  transformer_loading_warning_at_or_above_80_percent: [3, 'Transformer loading at or above the 80% warning level.'],
  lower_low_essential_supply_only: [4, 'Lower reservoir at/below 2 MCM: essential water supply only.'],
  water_supply_shortfall_recorded: [4, 'Water supply shortfall recorded.'],
  water_delivery_limited_by_pumping_power: [4, 'Water delivery limited by unavailable pumping power.'],
  hydraulic_constraint_violation_reported: [4, 'Hydraulic check reported a pressure or delivery breach (verification only).'],
  hydraulic_velocity_warning: [4, 'Hydraulic check: pipe velocity above the warning level (verification only).'],
  ac_constraint_violation_reported: [3, 'AC load flow reported a voltage or loading breach (verification only).'],
  ac_branch_loading_warning_at_or_above_80_percent: [3, 'AC load flow: branch loading at or above 80% (verification only).'],
  pumping_blocked_during_controlled_release: [4, 'Return pumping blocked during controlled release.'],
  pumping_stopped_lower_low: [4, 'Return pumping stopped: lower reservoir low.'],
  manual_pump_request_limited_by_solar_allocation_or_import_headroom: [4, 'Manual pump request reduced to the solar allocation / import headroom.'],
  pump_flow_limited_by_volume_or_unit_rating: [4, 'Pump flow limited by available volume or unit rating.'],
  pump_head_outside_envelope: [4, 'Pump head outside its operating envelope.'],
  no_pump_available: [4, 'No return pump available (fault).'],
  no_pumpable_volume_or_upper_headroom: [4, 'No pumpable lower volume or upper headroom.'],
};

/** Ground truth an operator cannot observe; leaks are known only through detector alarms (Anomalies tab). */
const HIDDEN = new Set(['pipeline_leak_active']);

export function describe(code: string): { phase: PhaseId | null; text: string } {
  if (HIDDEN.has(code)) return { phase: null, text: 'hidden ground truth' };
  if (TEXT[code]) return { phase: TEXT[code][0], text: TEXT[code][1] };
  if (code.startsWith('insufficient_upper_volume')) return { phase: 2, text: 'Insufficient upper volume for the turbine minimum flow.' };
  return { phase: null, text: code.replace(/_/g, ' ') };
}

export function reasonsForPhase(codes: string[], phase: PhaseId) {
  return codes.map(code => ({ code, ...describe(code) })).filter(r => r.phase === phase);
}
