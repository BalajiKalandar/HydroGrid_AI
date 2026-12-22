import type { v1 } from '@hydrogrid/contracts';

export type SupplyCategory = 'environment' | 'municipal' | 'industrial' | 'agricultural';
export interface SupplyEntry {
  target_delivery_m3: number; delivered_m3: number; shortfall_m3: number; withdrawal_m3: number; conveyed_m3: number;
  treatment_reject_m3: number; distribution_loss_m3: number; leakage_m3: number;
}
export interface ActiveEvent { event_type: string; target_asset_code: string; start_offset_h: number; duration_h: number }

/** Engine step record: shared-contract core fields plus the diagnostic fields the UI reads. */
export type Step = v1.SimulationStep & {
  hour_ist: number; rainfall_mm: number; poa_w_m2: number; natural_inflow_m3: number; gross_head_m: number;
  upper_level_end_m: number; lower_level_end_m: number; upper_evaporation_m3: number; lower_arrival_m3: number;
  pump_return_arrival_m3: number; upper_recycled_end_m3: number; recycled_share: number;
  hydro_flow_m3_s: number; hydro_net_head_m: number | null; hydro_unit_power_w: number[]; hydro_unit_flow_m3_s: number[];
  hydro_recycled_power_w: number; hydro_primary_power_w: number;
  solar_dc_w: number; solar_clipped_w: number; solar_block_ac_w: number[]; solar_cell_temperature_c: number;
  pump_flow_m3_s: number; pump_unit_flow_m3_s: number[]; pump_head_m: number | null; pump_unit_power_w: number[]; pump_request_w: number;
  curtailed_solar_w: number; curtailed_hydro_w: number; generation_used_w: number; distribution_pumping_w: number;
  main_transformer_loading_fraction: number; distribution_transformer_loading_fraction: number;
  distribution_transformers_available: number; transformer_unserved_w: number;
  supply: Record<SupplyCategory, SupplyEntry>; wastewater: Record<string, Record<string, number>>;
  active_events: ActiveEvent[];
};

export interface Kpis {
  import_wh: number; export_wh: number; net_export_wh: number; hydro_generation_wh: number; solar_generation_wh: number;
  return_pump_consumption_wh: number; pumped_from_lower_m3: number; returned_to_upper_m3: number; in_transit_to_upper_m3: number;
  recoverable_from_pumped_water_wh: number; upper_final_m3: number; lower_final_m3: number; unserved_electricity_wh: number;
  electrical_demand_fulfilment: number; water_shortfall_m3: number; water_demand_fulfilment: number;
  upper_spill_m3: number; lower_spill_downstream_m3: number;
}

export interface RunListItem {
  simulation_run_id: string; scenario_id: string; scenario_name: string; dispatch_mode: v1.RunRequest['dispatch_mode'];
  manual_pump_fraction: number | null; start_utc: string; end_utc: string; duration_hours: number; created_at: string;
  event_published_at: string | null; kpis: Kpis;
  /** R5/R9: verification the run requested (false on older API responses). */
  ac_load_flow?: boolean; hydraulic_network?: boolean;
  /** What-if events added to the scenario (0 on older API responses). */
  custom_events?: number;
}
export interface RunDetail extends RunListItem {
  summary: v1.SimulationResult['summary']; solvers: Record<string, string>; limitations: string[];
  initial_state: Record<string, number>; engine_version: string;
  detection_evaluation: DetectionEvaluation | null;
  request: Partial<v1.RunRequest>;
}

export interface DetectionEvaluation {
  events: { event_type: string; target_asset_code: string; first_step: number; last_step: number; detected: boolean; detection_delay_h: number | null }[];
  detections: number; true_positive_detections: number; false_positive_detections: number; missed_events: number;
  precision: number | null; recall: number | null; f1: number | null; mean_detection_delay_h: number | null; detector_version: string;
}

export interface AssetFeature {
  type: 'Feature'; id: string;
  geometry: { type: 'Point'; coordinates: number[] } | { type: 'LineString'; coordinates: number[][] } | { type: 'Polygon'; coordinates: number[][][] };
  properties: { asset_id: string; asset_code: string; phase_id: number; asset_type: string; name: string; elevation_m: number;
    design_parameters: Record<string, number | string | boolean>; criticality: string; provenance: string };
}

export interface ComparisonResult {
  comparison_id: string; identical_inputs: boolean; created_at: string; request: v1.ComparisonRequest;
  runs: { dispatch_mode: v1.RunRequest['dispatch_mode']; simulation_run_id: string; kpis: Kpis; flags: string[] }[];
}

export type Mode = v1.RunRequest['dispatch_mode'];
export type ScenarioDefinition = v1.ScenarioDefinition;
export type RunRequest = v1.RunRequest;
