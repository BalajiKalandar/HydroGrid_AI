import { z } from "zod";

export const schemaVersion = z.literal("1.0.0");
export const origin = z.enum(["synthetic_assumed", "synthetic_generated", "calculated", "simulated_observation", "externally_sourced", "ai_derived"]);
export const quality = z.enum(["good", "suspect", "bad", "missing", "estimated", "out_of_range"]);
export const mode = z.enum(["water_priority", "grid_priority", "hybrid", "manual"]);
export const unit = z.enum(["m3", "m3/s", "mm", "m", "Pa", "W", "Wh", "V", "A", "Hz", "W/m2", "degC", "fraction", "mm/s", "mg/L"]);
export const utc = z.string().datetime();
export const recordEnvelope = z.object({
  schema_version: schemaVersion, dataset_version: z.string().min(1), case_id: z.literal("HG-001"),
  scenario_id: z.string().regex(/^SCN-\d{3}$/), simulation_run_id: z.string().uuid(),
  asset_id: z.string().uuid(), step_index: z.number().int().nonnegative(), timestamp_utc: utc,
  provenance: origin,
}).strict();
export const metricRecord = recordEnvelope.extend({metric_code:z.string().min(1),value:z.number().finite().nullable(),unit,quality_flag:quality})
  .refine(v => v.value !== null || v.quality_flag === "missing", "Null values require missing quality")
  .refine(v => v.quality_flag !== "missing" || v.value === null, "Missing quality requires null value");
export const scenarioId = z.enum(["SCN-001","SCN-002","SCN-003","SCN-004","SCN-005","SCN-006","SCN-007","SCN-008","SCN-009","SCN-010"]);
export const runRequest = z.object({
  schema_version:schemaVersion, scenario_id:scenarioId, dispatch_mode:mode,
  duration_hours:z.number().int().min(1).max(72), start_utc:utc,
  manual_pump_fraction:z.number().min(0).max(1).optional(),
}).strict().refine(v=>v.dispatch_mode!=="manual" || v.manual_pump_fraction!==undefined, "Manual mode requires pump fraction");
export type RunRequest = z.infer<typeof runRequest>;
export const geometry = z.discriminatedUnion("type", [
  z.object({type:z.literal("Point"),coordinates:z.array(z.number().finite()).length(2)}).strict(),
  z.object({type:z.literal("LineString"),coordinates:z.array(z.array(z.number().finite()).length(2)).min(2)}).strict(),
  z.object({type:z.literal("Polygon"),coordinates:z.array(z.array(z.array(z.number().finite()).length(2)).min(4).refine(r=>r[0][0]===r.at(-1)![0] && r[0][1]===r.at(-1)![1],"Polygon ring must close")).min(1)}).strict(),
]);
export const port = z.object({port_id:z.string().min(1),domain:z.enum(["hydraulic","electrical","mechanical","monitoring"])}).strict();
export const asset = z.object({
  asset_id:z.string().uuid(),asset_code:z.string().regex(/^HG001-P[1-4]-[A-Z]{3}\d{3}$/),case_id:z.literal("HG-001"),
  phase_id:z.number().int().min(1).max(4),parent_asset_id:z.string().uuid().nullable(),asset_type:z.string().min(1),name:z.string().min(1),
  geometry, horizontal_crs:z.literal("EPSG:32643"),elevation_m:z.number().finite(),vertical_datum_id:z.literal("HG001-VD-01"),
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
