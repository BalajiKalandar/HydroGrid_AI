import { z } from "zod";

export const schemaVersion = z.literal("1.0.0");
export const origin = z.enum(["synthetic_assumed", "synthetic_generated", "calculated", "simulated_observation", "externally_sourced", "ai_derived"]);
export const quality = z.enum(["good", "suspect", "bad", "missing", "estimated", "out_of_range"]);
export const mode = z.enum(["water_priority", "grid_priority", "hybrid", "manual"]);
export const unit = z.enum(["m3", "m3/s", "mm", "m", "Pa", "W", "Wh", "V", "A", "Hz", "W/m2", "degC", "fraction", "mm/s", "mg/L"]);
export const utc = z.string().datetime();
/** Project Studio: case IDs are project codes (HG-001 is the built-in project). */
export const caseId = z.string().regex(/^[A-Z]{2,4}-\d{3}$/);
export const recordEnvelope = z.object({
  schema_version: schemaVersion, dataset_version: z.string().min(1), case_id: caseId,
  scenario_id: z.string().regex(/^SCN-\d{3}$/), simulation_run_id: z.string().uuid(),
  asset_id: z.string().uuid(), step_index: z.number().int().nonnegative(), timestamp_utc: utc,
  provenance: origin,
}).strict();
export const metricRecord = recordEnvelope.extend({metric_code:z.string().min(1),value:z.number().finite().nullable(),unit,quality_flag:quality})
  .refine(v => v.value !== null || v.quality_flag === "missing", "Null values require missing quality")
  .refine(v => v.quality_flag !== "missing" || v.value === null, "Missing quality requires null value");
/** Scenario template IDs: HG-001 ships SCN-001…SCN-010; project kits define their own (SCN-nnn). */
export const scenarioId = z.string().regex(/^SCN-\d{3}$/);
export const runRequest = z.object({
  schema_version:schemaVersion, scenario_id:scenarioId, dispatch_mode:mode,
  duration_hours:z.number().int().min(1).max(72), start_utc:utc,
  manual_pump_fraction:z.number().min(0).max(1).optional(),
  /** B3: opt-in AC load-flow verification of the committed dispatch on a provisional network. */
  ac_load_flow:z.boolean().optional(),
  /** B3b: opt-in steady-state hydraulic verification of the committed supply on a provisional network. */
  hydraulic_network:z.boolean().optional(),
  /** What-if: up to six physical events added to the scenario's own; the engine validates targets and overlaps. */
  extra_events:z.array(z.lazy(()=>physicalEvent)).max(6).optional(),
}).strict().refine(v=>v.dispatch_mode!=="manual" || v.manual_pump_fraction!==undefined, "Manual mode requires pump fraction");
export type RunRequest = z.infer<typeof runRequest>;
export const geometry = z.discriminatedUnion("type", [
  z.object({type:z.literal("Point"),coordinates:z.array(z.number().finite()).length(2)}).strict(),
  z.object({type:z.literal("LineString"),coordinates:z.array(z.array(z.number().finite()).length(2)).min(2)}).strict(),
  z.object({type:z.literal("Polygon"),coordinates:z.array(z.array(z.array(z.number().finite()).length(2)).min(4).refine(r=>r[0][0]===r.at(-1)![0] && r[0][1]===r.at(-1)![1],"Polygon ring must close")).min(1)}).strict(),
]);
export const port = z.object({port_id:z.string().min(1),domain:z.enum(["hydraulic","electrical","mechanical","monitoring"])}).strict();
export const asset = z.object({
  asset_id:z.string().uuid(),asset_code:z.string().regex(/^HG001-P[1-4]-[A-Z]{3}\d{3}$/),case_id:caseId,
  phase_id:z.number().int().min(1).max(4),parent_asset_id:z.string().uuid().nullable(),asset_type:z.string().min(1),name:z.string().min(1),
  geometry, horizontal_crs:z.string().regex(/^EPSG:\d{4,5}$/),elevation_m:z.number().finite(),vertical_datum_id:z.string().min(1),
  design_parameters:z.record(z.union([z.number().finite(),z.string(),z.boolean()])),criticality:z.enum(["low","medium","high","critical"]),
  model_ref:z.string().nullable(),simulation_ref:z.string().nullable(),provenance:origin,schema_version:schemaVersion,dataset_version:z.string().min(1),ports:z.array(port),
}).strict();
export type Asset = z.infer<typeof asset>;
export const connection = z.object({
  connection_id:z.string().uuid(),source_asset_id:z.string().uuid(),source_port_id:z.string().nullable(),
  target_asset_id:z.string().uuid(),target_port_id:z.string().nullable(),
  connection_type:z.enum(["contains","hydraulic_connects","electrical_connects","mechanical_connects","monitors","serves","depends_on","located_on"]),
  directionality:z.enum(["directed","bidirectional"]),design_parameters:z.record(z.union([z.number().finite(),z.string(),z.boolean()])),provenance:origin,
}).strict().refine(v=>!v.connection_type.endsWith("_connects") || !!(v.source_port_id && v.target_port_id), "Physical connections require ports");
export type Connection = z.infer<typeof connection>;

// ---- M3: registry exchange, simulation results and comparisons (Python intelligence -> API persistence)
const finite = z.number().finite();
const nonNegative = finite.nonnegative();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export const sensor = z.object({
  sensor_id:z.string().uuid(),station_asset_id:z.string().uuid(),monitored_asset_id:z.string().uuid(),
  metric_code:z.string().min(1),unit,sampling_interval_s:z.number().int().positive(),provenance:origin,schema_version:schemaVersion,
}).strict();
export type Sensor = z.infer<typeof sensor>;
export const registryPayload = z.object({
  dataset_version:z.string().min(1),identity_sha256:sha256,accepted:z.boolean(),
  assets:z.array(asset).min(1),connections:z.array(connection),sensors:z.array(sensor),
}).strict();
export type RegistryPayload = z.infer<typeof registryPayload>;

const unitStatus = z.enum(["running","standby","faulted"]);
/** Core per-step fields are typed; the engine's remaining diagnostic fields pass through unchanged. */
export const simulationStep = z.object({
  step_index:z.number().int().nonnegative(),timestamp_utc:utc,interval_end_utc:utc,
  upper_storage_start_m3:nonNegative,upper_storage_end_m3:nonNegative,lower_storage_start_m3:nonNegative,lower_storage_end_m3:nonNegative,
  transit_to_upper_end_m3:nonNegative,transit_to_lower_end_m3:nonNegative,
  turbine_release_m3:nonNegative,pump_withdrawal_m3:nonNegative,upper_spill_m3:nonNegative,lower_spill_m3:nonNegative,supply_withdrawal_m3:nonNegative,
  hydro_power_w:nonNegative,solar_ac_w:nonNegative,pump_power_w:nonNegative,import_w:nonNegative,export_w:nonNegative,losses_w:nonNegative,
  load_demand_w:z.record(nonNegative),load_served_w:z.record(nonNegative),load_unserved_w:z.record(nonNegative),
  hydro_unit_status:z.array(unitStatus),pump_unit_status:z.array(unitStatus),reasons:z.array(z.string()),flags:z.array(z.string()),
  residual_upper_m3:finite,residual_lower_m3:finite,residual_system_m3:finite,residual_electricity_w:finite,
  // DR-001 (optional so runs persisted before DR-001 still parse): pumping power actually used, by category.
  distribution_pumping_w:nonNegative.optional(),water_distribution_pumping_w:nonNegative.optional(),
  irrigation_pumping_w:nonNegative.optional(),pumping_lower_stage_m:finite.optional(),residual_pumping_power_w:finite.optional(),
}).passthrough().refine(s=>!(s.import_w>0 && s.export_w>0),"Simultaneous import and export");
export type SimulationStep = z.infer<typeof simulationStep>;
const ledger = z.record(z.union([finite,z.record(finite)]));
const count = z.number().int().nonnegative();
/** Present only when the run requested ac_load_flow. Reports breaches; never changes the dispatch ledger. */
export const acSummary = z.object({
  solver:z.string().min(1),network_status:z.string().min(1),steps_solved:count,steps_de_energised:count,
  steps_with_violations:count,steps_with_warnings:count,violation_counts:z.record(count),
  min_voltage_pu:finite.nullable(),max_voltage_pu:finite.nullable(),
  max_line_loading_fraction:finite.nullable(),max_transformer_loading_fraction:finite.nullable(),
  ac_losses_wh:finite,simplified_losses_wh:finite,ac_net_export_wh:finite,max_abs_pcc_delta_vs_simplified_w:finite,
  max_abs_residual_active_w:finite,max_abs_residual_reactive_var:finite,
}).strict();
export type AcSummary = z.infer<typeof acSummary>;
/** Present only when the run requested hydraulic_network. Reports breaches; never changes the supply ledger.
 * DR-001: engine_pumping_wh is the engine's authoritative pumping energy; WNTR (hydraulic_pumping_wh) verifies it. */
export const hydraulicSummary = z.object({
  solver:z.string().min(1),network_status:z.string().min(1),steps_solved:count,steps_with_violations:count,
  steps_with_warnings:count,violation_counts:z.record(count),
  min_service_pressure_m:finite.nullable(),max_service_pressure_m:finite.nullable(),
  max_velocity_m_s:finite,max_required_lift_m:finite,hydraulic_pumping_wh:finite,simplified_pumping_wh:finite,
  // DR-001: simplified_pumping_wh is a deprecated alias of engine_pumping_wh; the new fields are optional so
  // hydraulic runs stored before DR-001 still parse.
  engine_pumping_wh:finite.optional(),max_abs_pumping_delta_vs_engine_w:finite.optional(),
  service_delivered_delta_m3:finite,leakage_delta_m3:finite,max_continuity_residual_m3_s:finite,
}).strict();
export type HydraulicSummary = z.infer<typeof hydraulicSummary>;
export const simulationSummary = z.object({
  energy_wh:ledger,water_m3:ledger,storage_m3:z.record(finite),
  steps_with_unserved_load:z.number().int().nonnegative(),steps_with_water_shortfall:z.number().int().nonnegative(),
  flags:z.array(z.string()),reasons:z.array(z.string()),electrical_ac:acSummary.optional(),
  hydraulic:hydraulicSummary.optional(),
}).strict();
export const simulationResult = z.object({
  schema_version:schemaVersion,case_id:caseId,dataset_version:z.string().min(1),simulation_run_id:z.string().uuid(),
  status:z.literal("valid"),provenance:z.literal("calculated"),scenario_id:scenarioId,scenario_name:z.string().min(1),dispatch_mode:mode,
  manual_pump_fraction:z.number().min(0).max(1).nullable(),start_utc:utc,end_utc:utc,duration_hours:z.number().int().min(1).max(72),
  step_seconds:z.literal(3600),request:z.record(z.unknown()),engine_version:z.string().min(1),code_sha256:sha256,
  input_hashes:z.record(sha256),forcing_ref:z.string().min(1),solvers:z.record(z.string()),
  initial_state:z.record(finite),final_state:z.record(finite),steps:z.array(simulationStep).min(1).max(72),
  summary:simulationSummary,validation:z.object({passed:z.literal(true)}).passthrough(),limitations:z.array(z.string()).min(1),
  metric_records:z.array(metricRecord).optional(),
  observations:z.array(z.lazy(() => observation)).optional(),
  anomalies:z.array(z.lazy(() => anomaly)).optional(),
  detection_evaluation:z.record(z.unknown()).optional(),
}).strict()
  .refine(v=>v.steps.length===v.duration_hours,"Step count must equal duration_hours")
  .refine(v=>v.steps.every((s,i)=>s.step_index===i),"Steps must be contiguous from 0");
export type SimulationResult = z.infer<typeof simulationResult>;

export const physicalEvent = z.object({
  event_type:z.enum(["turbine_trip","pump_trip","grid_outage","transformer_outage","pipeline_leak"]),
  target_asset_code:z.string().regex(/^HG001-P[1-4]-[A-Z]{3}\d{3}$/),start_offset_h:z.number().int().nonnegative(),
  duration_h:z.number().int().positive(),parameters:z.record(finite),
}).strict();
export const scenarioDefinition = z.object({
  scenario_id:scenarioId,name:z.string().min(1),mandatory:z.boolean(),implementation_status:z.string().min(1),
  duration_hours:z.number().int().min(1).max(72),default_start_utc:utc,initial_state:z.record(finite.nullable()),
  demand_overrides:z.record(z.unknown()),physical_events:z.array(physicalEvent),sensor_events:z.array(z.record(z.unknown())),
  expected_behaviour:z.string().min(1),
}).strict();
export type ScenarioDefinition = z.infer<typeof scenarioDefinition>;

export const comparisonRequest = z.object({
  schema_version:schemaVersion,scenario_id:scenarioId,start_utc:utc,duration_hours:z.number().int().min(1).max(72),
  modes:z.array(mode).min(2).max(4).refine(m=>new Set(m).size===m.length,"Modes must be unique"),
  manual_pump_fraction:z.number().min(0).max(1).optional(),
  /** What-if events applied identically to every mode's run (same rules as RunRequest.extra_events). */
  extra_events:z.array(z.lazy(()=>physicalEvent)).max(6).optional(),
}).strict().refine(v=>!v.modes.includes("manual") || v.manual_pump_fraction!==undefined,"Manual mode requires pump fraction");
export type ComparisonRequest = z.infer<typeof comparisonRequest>;

// ---- M6: simulated observations, detector anomalies, inspection imagery and AI assessments
const assetCode = z.string().regex(/^HG001-P[1-4]-[A-Z]{3}\d{3}$/);
export const observation = z.object({
  observation_id:z.string().uuid(),sensor_id:z.string().uuid(),asset_id:z.string().uuid(),asset_code:assetCode,
  simulation_run_id:z.string().uuid(),scenario_id:z.string().regex(/^SCN-\d{3}$/),step_index:z.number().int().nonnegative(),
  timestamp_utc:utc,metric_code:z.string().min(1),observed_value:finite.nullable(),unit,quality_flag:quality,
  received_at_utc:utc,sequence_number:z.number().int().nonnegative(),dataset_version:z.string().min(1),
  provenance:z.literal("simulated_observation"),schema_version:schemaVersion,
}).strict().refine(o=>(o.observed_value===null)===(o.quality_flag==="missing"),"Null value only with missing quality");
export type Observation = z.infer<typeof observation>;
export const anomalyCategory = z.enum(["leak","unit_unavailable_suspected","transformer_overload","transformer_loading_warning","supply_interruption"]);
export const anomaly = z.object({
  anomaly_id:z.string().uuid(),simulation_run_id:z.string().uuid(),scenario_id:z.string().regex(/^SCN-\d{3}$/),
  detector_version:z.string().min(1),category:anomalyCategory,anomaly_type:z.enum(["point","contextual","collective"]),
  phase_id:z.number().int().min(1).max(4),asset_code:assetCode,asset_id:z.string().uuid(),severity:z.enum(["minor","moderate","major","critical"]),
  start_step:z.number().int().nonnegative(),end_step:z.number().int().nonnegative(),detected_step:z.number().int().nonnegative(),
  onset_utc:utc,detected_utc:utc,end_utc:utc,method:z.string().min(1),evidence:z.record(z.unknown()),
  estimated_magnitude:z.record(z.unknown()).nullable(),confidence:z.enum(["low","medium","high"]),provenance:z.literal("calculated"),schema_version:schemaVersion,
}).strict().refine(a=>a.start_step<=a.end_step && a.start_step<=a.detected_step,"Anomaly steps out of order");
export type Anomaly = z.infer<typeof anomaly>;

export const inspectionItem = z.object({
  image:z.object({
    image_id:z.string().uuid(),inspection_id:z.string().uuid(),asset_id:z.string().uuid(),asset_code:assetCode,case_id:caseId,
    scenario_id:z.string().nullable(),simulation_run_id:z.string().uuid().nullable(),timestamp_utc:utc,image_type:z.enum(["RGB","thermal","aerial"]),
    width_px:z.number().int().positive(),height_px:z.number().int().positive(),media_type:z.literal("image/png"),
    camera_parameters:z.record(z.unknown()),generation_method:z.string().min(1),source_image_id:z.string().uuid().nullable(),
    event_id:z.string().uuid().nullable(),provenance:origin,checksum_sha256:sha256,schema_version:schemaVersion,
  }).strict(),
  annotation:z.object({
    annotation_id:z.string().uuid(),image_id:z.string().uuid(),defect_class:z.string().min(1),component_name:z.string().min(1),
    severity_class:z.enum(["minor","moderate","major","critical"]).nullable(),box:z.array(z.number().int()).length(4).nullable(),
    mask_ref:z.string().nullable(),visibility:z.string(),source:z.string(),review_status:z.string(),
  }).strict(),
  analysis:z.object({
    analysis_id:z.string().uuid(),image_id:z.string().uuid(),method:z.string().min(1),predicted_class:z.string().min(1),
    features:z.record(finite),provenance:z.literal("calculated"),limitations:z.string().min(1),
  }).strict(),
  png_base64:z.string().min(1),
}).strict();
export const inspectionCatalog = z.object({ images:z.array(inspectionItem).min(1), evaluation:z.record(z.unknown()) }).strict();
export type InspectionCatalog = z.infer<typeof inspectionCatalog>;

export const toolName = z.enum(["get_system_state","get_asset_state","get_sensor_history","get_active_anomalies","analyze_inspection","get_forecast",
  "trace_dependencies","compare_dispatch_modes","evaluate_setpoints","get_constraint_violations","get_water_energy_balance","get_operational_kpis"]);
export const assessRequest = z.object({ question:z.string().trim().min(1).max(2000), simulation_run_id:z.string().uuid(),
  step_index:z.number().int().min(0).max(71).optional() }).strict();
export const aiAssessment = z.object({
  assessment_id:z.string().uuid(),simulation_run_id:z.string().uuid(),question:z.string().min(1),step_index:z.number().int().nonnegative(),
  intents:z.array(z.string()).min(1),affected_asset_ids:z.array(z.string().uuid()),summary:z.string().min(1),
  findings:z.array(z.object({finding_id:z.string().uuid(),statement:z.string().min(1),status:z.enum(["confirmed","hypothesis"]),
    evidence_refs:z.array(z.string().uuid()).min(1)}).strict()),
  evidence_refs:z.array(z.object({evidence_id:z.string().uuid(),tool:toolName,args:z.record(z.unknown()),retrieved_at_utc:utc,summary:z.string()}).strict()).min(1),
  probable_causes:z.array(z.record(z.unknown())),cross_phase_impacts:z.array(z.record(z.unknown())),
  recommended_actions:z.array(z.object({action:z.string().min(1),rationale:z.string(),requires_human_approval:z.literal(true),
    executable:z.boolean(),validation:z.record(z.unknown()).nullable()}).strict().refine(a=>!a.executable || a.validation!==null,"Executable actions must be validated")),
  constraint_status:z.record(z.unknown()),confidence_level:z.enum(["low","medium","high"]),limitations:z.array(z.string()).min(1),
  generated_by:z.string().min(1),llm_used:z.boolean(),provenance:z.enum(["calculated","ai_derived"]),schema_version:schemaVersion,created_at_utc:utc,
}).strict().refine(a=>{ const known=new Set(a.evidence_refs.map(e=>e.evidence_id)); return a.findings.every(f=>f.evidence_refs.every(r=>known.has(r))); },
  "Every finding must cite evidence retrieved in this assessment");
export type AiAssessment = z.infer<typeof aiAssessment>;

// ---- B2: causal forecast exchange (synthetic history, not realized future forcing)
export const forecastRequest = z.object({
  as_of_step:z.number().int().min(23).max(71), dispatch_mode:mode.optional(),
  manual_pump_fraction:finite.min(0).max(1).optional(),
  objective:z.enum(["balanced","water_security","grid_exchange"]).default("balanced"),
}).strict();
const forecastLoads = z.object({residential:nonNegative,commercial:nonNegative,industrial:nonNegative,
  agricultural:nonNegative,station_auxiliary:nonNegative,water_infrastructure:nonNegative}).strict();
const forecastWater = z.object({environment:nonNegative,municipal:nonNegative,industrial:nonNegative,agricultural:nonNegative}).strict();
export const forecastHistory = z.object({
  step_index:z.number().int().min(0).max(71),timestamp_utc:utc,interval_end_utc:utc,
  upper_storage_start_m3:nonNegative,upper_storage_end_m3:nonNegative,lower_storage_end_m3:nonNegative,
  transit_to_upper_end_m3:nonNegative,transit_to_lower_end_m3:nonNegative,upper_recycled_end_m3:nonNegative,
  tank_municipal_end_m3:nonNegative.optional(),tank_industrial_end_m3:nonNegative.optional(), // DR-002, absent before it
  natural_inflow_m3:nonNegative,rainfall_mm:nonNegative,poa_w_m2:nonNegative,air_temperature_c:finite,upper_evaporation_m3:nonNegative,
  load_demand_w:forecastLoads,water_demand_m3:forecastWater,hydro_unit_status:z.array(unitStatus).length(2),
  pump_unit_status:z.array(unitStatus).length(2),distribution_transformers_available:z.number().int().min(0).max(2),grid_outage:z.boolean(),
}).strict().refine(h=>Date.parse(h.timestamp_utc)%3600000===0 && Date.parse(h.interval_end_utc)-Date.parse(h.timestamp_utc)===3600000,"History must be hourly")
  .refine(h=>h.upper_recycled_end_m3<=h.upper_storage_end_m3,"Recycled volume exceeds upper storage");
export const forecastInput = z.object({
  schema_version:schemaVersion,simulation_run_id:z.string().uuid(),scenario_id:scenarioId,
  as_of_step:z.number().int().min(23).max(71),dispatch_mode:mode,manual_pump_fraction:finite.min(0).max(1).nullable().default(null),
  objective:z.enum(["balanced","water_security","grid_exchange"]).default("balanced"),history:z.array(forecastHistory).length(24),
}).strict().refine(v=>v.dispatch_mode!=="manual" || v.manual_pump_fraction!==null,"Manual forecast requires pump fraction")
  .refine(v=>v.history.every((h,i)=>h.step_index===v.as_of_step-23+i && (i===0 || h.timestamp_utc===v.history[i-1].interval_end_utc)),"History must end at cutoff with 24 contiguous hours");
export type ForecastInput = z.infer<typeof forecastInput>;
export const forecastPoint = z.object({timestamp_utc:utc,interval_end_utc:utc,upper_storage_m3:nonNegative,lower_storage_m3:nonNegative,
  inflow_m3_s:nonNegative,hydro_generation_w:nonNegative,solar_generation_w:nonNegative,electricity_demand_w:nonNegative,
  water_demand_m3_s:nonNegative,pump_power_w:nonNegative}).strict();
const forecastValidation = z.object({passed:z.literal(true),max_abs_residual:z.object({
  residual_upper_m3:nonNegative,residual_lower_m3:nonNegative,residual_system_m3:nonNegative,
  residual_supply_ledger_m3:nonNegative,residual_electricity_w:nonNegative}).strict()}).strict();
const forecastCandidate = z.object({dispatch_mode:mode,feasible:z.boolean(),rejection_reason:z.string().nullable(),
  ranking_key:z.array(finite).length(6).nullable(),upper_storage_end_m3:nonNegative.nullable(),lower_storage_end_m3:nonNegative.nullable(),
  net_export_wh:finite.nullable(),pump_energy_wh:nonNegative.nullable(),water_shortfall_m3:nonNegative.nullable(),
  electricity_unserved_wh:nonNegative.nullable(),spill_m3:nonNegative.nullable(),validation:forecastValidation.nullable(),
}).strict().refine(c=>c.feasible ? c.validation!==null && c.ranking_key!==null && c.rejection_reason===null : c.validation===null && c.rejection_reason!==null,"Candidate feasibility must be explicit");
/** Advisory hourly schedule: policy rollout on the best fixed mode; never ranked worse than it, never executable. */
const forecastSchedule = z.object({hourly_modes:z.array(z.enum(["water_priority","grid_priority","hybrid"])).length(24),base_mode:z.enum(["water_priority","grid_priority","hybrid"]),
  changed_hours:z.number().int().min(0).max(24),requires_human_approval:z.literal(true),executable:z.literal(false),
  feasible:z.literal(true),rejection_reason:z.null(),ranking_key:z.array(finite).length(6),upper_storage_end_m3:nonNegative,
  lower_storage_end_m3:nonNegative,net_export_wh:finite,pump_energy_wh:nonNegative,water_shortfall_m3:nonNegative,
  electricity_unserved_wh:nonNegative,spill_m3:nonNegative,validation:forecastValidation}).strict();
export const forecastResult = z.object({
  schema_version:schemaVersion,forecast_id:z.string().uuid(),simulation_run_id:z.string().uuid(),scenario_id:scenarioId,
  as_of_step:z.number().int().min(23).max(71),issued_at_utc:utc,history_start_utc:utc,horizon_hours:z.literal(24),
  model_version:z.string().min(1),input_sha256:sha256,code_sha256:sha256,provenance:z.literal("calculated"),
  synthetic:z.literal(true),data_basis:z.literal("synthetic_simulation_history"),dispatch_mode:mode,manual_pump_fraction:finite.min(0).max(1).nullable(),
  points:z.array(forecastPoint).length(24),steps:z.array(simulationStep).length(24),candidates:z.array(forecastCandidate).min(3).max(4),
  initial_state:z.record(nonNegative),validation:forecastValidation,solvers:z.record(z.string()),limitations:z.array(z.string()).min(1),
  recommendation:z.object({dispatch_mode:mode,objective:z.enum(["balanced","water_security","grid_exchange"]),
    requires_human_approval:z.literal(true),executable:z.literal(false),ranking_order:z.array(z.string()).length(6),rationale:z.string().min(1)}).strict(),
  schedule:forecastSchedule.nullable().optional(),
}).strict().refine(v=>v.points.every((p,i)=>Date.parse(p.timestamp_utc)===Date.parse(v.issued_at_utc)+i*3600000 && Date.parse(p.interval_end_utc)===Date.parse(p.timestamp_utc)+3600000
  && p.timestamp_utc===v.steps[i].timestamp_utc && v.steps[i].step_index===i),"Forecast must be 24 consecutive hours starting at cutoff")
  .refine(v=>v.candidates.some(c=>c.feasible && c.dispatch_mode===v.recommendation.dispatch_mode),"Recommendation must select a validated candidate");
export type ForecastResult = z.infer<typeof forecastResult>;

// ---- B4: engineering knowledge index (RAG). Retrieved text is untrusted data, never instructions.
export const knowledgeStatus = z.enum(["current_approved","current","proposed","historical","superseded"]);
export const phaseTag = z.enum(["P1","P2","P3","P4"]);
const knowledgeChunkIn = z.object({
  chunk_id:z.string().uuid(),ordinal:z.number().int().nonnegative(),section_path:z.array(z.string()),section:z.string().min(1),
  text:z.string().min(1),content_hash:sha256,status:knowledgeStatus,superseded_by:z.string().nullable(),status_note:z.string().nullable(),
  phases:z.array(phaseTag),source_type:z.string().min(1),embedding:z.array(finite).length(384),
}).strict();
/** Intelligence -> API: documents whose index key changed (with embedded chunks); unchanged ones by ID only. */
export const knowledgeCorpus = z.object({
  manifest_version:z.string().min(1),chunker_version:z.string().min(1),
  embedding:z.object({model:z.string().min(1),dimensions:z.literal(384),semantic:z.boolean()}).strict(),
  current_document_ids:z.array(z.string().uuid()),unchanged_document_ids:z.array(z.string().uuid()),
  changed:z.array(z.object({
    document_id:z.string().uuid(),path:z.string().min(1),title:z.string().min(1),source_type:z.string().min(1),status:knowledgeStatus,
    superseded_by:z.string().nullable(),revision:z.string().min(1),content_hash:sha256,phases:z.array(phaseTag),
    provenance:z.record(z.unknown()),chunk_count:z.number().int().nonnegative(),index_key:sha256,embedding_model:z.string().min(1),
    chunks:z.array(knowledgeChunkIn),
  }).strict().refine(d=>d.chunks.length===d.chunk_count,"Chunk count mismatch")),
  rejected:z.array(z.object({path:z.string().min(1),reason:z.string().min(1),rules:z.array(z.string()).optional()}).strict()),
}).strict();
export type KnowledgeCorpus = z.infer<typeof knowledgeCorpus>;
export const queryEmbedding = z.object({model:z.string().min(1),dimensions:z.literal(384),vectors:z.array(z.array(finite).length(384)).min(1)}).strict();
const csv = <T extends z.ZodTypeAny>(item:T) => z.preprocess(v=>typeof v==="string" ? v.split(",").map(s=>s.trim()).filter(Boolean) : v, z.array(item).max(10));
export const knowledgeSearchQuery = z.object({
  q:z.string().trim().min(2).max(500),k:z.coerce.number().int().min(1).max(20).default(6),
  phases:csv(phaseTag).optional(),source_types:csv(z.string().min(1).max(40)).optional(),statuses:csv(knowledgeStatus).optional(),
  include_superseded:z.enum(["true","false"]).transform(v=>v==="true").or(z.boolean()).default(false),
  path_prefix:z.string().max(200).optional(),
}).strict();
export const knowledgeCitation = z.object({
  chunk_id:z.string().uuid(),document_id:z.string().uuid(),path:z.string().min(1),title:z.string().min(1),section:z.string().min(1),
  section_path:z.array(z.string()),source_type:z.string().min(1),status:knowledgeStatus,superseded_by:z.string().nullable(),
  status_note:z.string().nullable(),phases:z.array(phaseTag),revision:z.string().min(1),text:z.string().min(1),
  score:finite,vector_similarity:finite,keyword_score:finite,
}).strict();
export type KnowledgeCitation = z.infer<typeof knowledgeCitation>;
export const knowledgeSearchResult = z.object({
  query:z.string(),embedding_model:z.string().min(1),results:z.array(knowledgeCitation),
  untrusted_content:z.literal(true),note:z.string().min(1),
}).strict();
export type KnowledgeSearchResult = z.infer<typeof knowledgeSearchResult>;

// ---- B5-B7 central assistant (additive; POST /api/assistant keeps the aiAssessment contract) ----
export const statementKind = z.enum(["approved_knowledge","simulated_observation","calculated_result","forecast",
  "detector_inference","llm_hypothesis","recommendation"]);
export const assistantContext = z.object({
  simulation_run_id:z.string().uuid().nullable().optional(), step_index:z.number().int().min(0).max(71).nullable().optional(),
  asset_code:assetCode.nullable().optional(), phase:phaseTag.nullable().optional(), as_of_step:z.number().int().min(0).max(71).nullable().optional(),
}).strict();
/** Public request. Omit conversation_id to start a conversation; reuse the returned one for follow-ups. */
export const assistantAskRequest = z.object({
  question:z.string().trim().min(1).max(2000), conversation_id:z.string().uuid().optional(), context:assistantContext.default({}),
  /** Project Studio: the active project; a run in context must belong to it. Defaults to the built-in HG-001 project. */
  project_id:z.string().uuid().optional(),
}).strict();
export const assistantScope = z.object({
  simulation_run_id:z.string().uuid().nullable(), step_index:z.number().int().nonnegative().nullable(), asset_code:assetCode.nullable(),
  phase:phaseTag.nullable(), as_of_step:z.number().int().nonnegative().nullable(), scenario_id:z.string().nullable(),
  inherited:z.array(z.enum(["asset_code","step_index","phase","intents"])),
  history_turns_used:z.number().int().nonnegative(), history_turns_isolated:z.number().int().nonnegative(),
}).strict();
export const centralStatement = z.object({
  statement_id:z.string().uuid(), ref:z.string().regex(/^[SH]\d+$/), kind:statementKind, text:z.string().min(1),
  evidence_refs:z.array(z.string().uuid()), citation_refs:z.array(z.string().uuid()), knowledge_status:knowledgeStatus.nullable(),
  requires_human_approval:z.boolean(),
}).strict().refine(s=>s.evidence_refs.length+s.citation_refs.length>0,"Statement without evidence")
  .refine(s=>s.requires_human_approval===(s.kind==="recommendation"),"Recommendations, and only they, need approval");
export const centralAnswer = z.object({
  schema_version:z.literal("1.0.0"), answer_id:z.string().uuid(), conversation_id:z.string().uuid(), turn_index:z.number().int().nonnegative(),
  question:z.string().min(1), created_at_utc:z.string().endsWith("Z"), scope:assistantScope, intents:z.array(z.string()),
  route:z.enum(["knowledge","run","combined","unanswerable"]), answer:z.string().min(1), answer_statement_refs:z.array(z.string()),
  statements:z.array(centralStatement),
  evidence:z.array(z.object({evidence_id:z.string().uuid(),tool:z.string().min(1),args:z.record(z.unknown()),
    retrieved_at_utc:z.string(),summary:z.string()}).strict()),
  citations:z.array(z.object({chunk_id:z.string().uuid(),path:z.string(),title:z.string(),section:z.string(),status:knowledgeStatus,
    superseded_by:z.string().nullable(),revision:z.string().nullable(),source_type:z.string(),excerpt:z.string(),
    vector_similarity:finite.nullable(),quoted:z.boolean()}).strict()),
  missing_evidence:z.array(z.string()), limitations:z.array(z.string()).min(1),
  approval_required:z.boolean(), actuation:z.literal("none"), llm_used:z.boolean(),
  generated_by:z.enum(["central_deterministic_v1","central_langgraph_v1"]), provenance:z.enum(["calculated","ai_derived"]),
  metrics:z.object({latency_ms:z.number().int().nonnegative(),llm_calls:z.number().int().min(0).max(1),
    input_tokens:z.number().int().nonnegative().nullable(),output_tokens:z.number().int().nonnegative().nullable(),
    tool_calls:z.number().int().nonnegative(),knowledge_queries:z.number().int().min(0).max(1)}).strict(),
}).strict().superRefine((a,ctx)=>{
  const ev=new Set(a.evidence.map(e=>e.evidence_id)), ch=new Set(a.citations.map(c=>c.chunk_id));
  for (const s of a.statements) {
    if (!s.evidence_refs.every(r=>ev.has(r)) || !s.citation_refs.every(r=>ch.has(r))) ctx.addIssue({code:"custom",message:`Unresolved reference in ${s.ref}`});
  }
  if (a.approval_required !== a.statements.some(s=>s.kind==="recommendation")) ctx.addIssue({code:"custom",message:"approval_required mismatch"});
});
export type CentralAnswer = z.infer<typeof centralAnswer>;
/** API -> intelligence: request plus the bounded history the API stores (scopes only, never prior answers). */
export const assistantAskInternal = z.object({
  question:z.string().min(1).max(2000), conversation_id:z.string().uuid(), turn_index:z.number().int().nonnegative(),
  context:assistantContext, history:z.array(z.object({question:z.string(),intents:z.array(z.string()),scope:z.record(z.unknown())}).strict()).max(6),
  project_id:z.string().uuid().optional(), version_id:z.string().uuid().nullable().optional(), builtin:z.boolean().optional(),
  /** Wording and asset naming: project code, data mode and engine slot code -> project asset ID. */
  project_code:z.string().max(20).optional(), data_mode:z.enum(["synthetic","measured","mixed"]).optional(),
  source_ids:z.record(z.string()).optional(),
}).strict();
