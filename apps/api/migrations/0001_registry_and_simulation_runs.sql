-- 0001: authoritative registry and simulation persistence. Migrations own the schema from M3;
-- infrastructure/database/init.sql only enables extensions on a fresh volume.
CREATE EXTENSION IF NOT EXISTS postgis;

-- The init-only v0 placeholder table (v0 provenance synthetic/real/hybrid, never populated) is kept
-- under an explicit legacy name instead of being dropped or mixed with v1 truth.
ALTER TABLE IF EXISTS public.assets RENAME TO legacy_assets_v0;

CREATE TABLE registry_versions (
  dataset_version text PRIMARY KEY,
  identity_sha256 char(64) NOT NULL,
  accepted boolean NOT NULL,
  asset_count integer NOT NULL CHECK (asset_count > 0),
  connection_count integer NOT NULL CHECK (connection_count >= 0),
  sensor_count integer NOT NULL CHECK (sensor_count >= 0),
  loaded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE registry_assets (
  asset_id uuid PRIMARY KEY,
  asset_code text NOT NULL UNIQUE CHECK (asset_code ~ '^HG001-P[1-4]-[A-Z]{3}[0-9]{3}$'),
  case_id text NOT NULL CHECK (case_id = 'HG-001'),
  phase_id smallint NOT NULL CHECK (phase_id BETWEEN 1 AND 4),
  parent_asset_id uuid REFERENCES registry_assets (asset_id) DEFERRABLE INITIALLY DEFERRED,
  asset_type text NOT NULL,
  name text NOT NULL,
  geom geometry(Geometry, 32643) NOT NULL CHECK (ST_IsValid(geom)),
  elevation_m double precision NOT NULL,
  vertical_datum_id text NOT NULL,
  design_parameters jsonb NOT NULL CHECK (jsonb_typeof(design_parameters) = 'object'),
  criticality text NOT NULL CHECK (criticality IN ('low', 'medium', 'high', 'critical')),
  model_ref text,
  simulation_ref text,
  provenance text NOT NULL CHECK (provenance IN ('synthetic_assumed', 'synthetic_generated', 'calculated', 'simulated_observation', 'externally_sourced', 'ai_derived')),
  schema_version text NOT NULL,
  dataset_version text NOT NULL REFERENCES registry_versions (dataset_version)
);
CREATE INDEX registry_assets_geom_idx ON registry_assets USING gist (geom);
CREATE INDEX registry_assets_phase_idx ON registry_assets (phase_id);

CREATE TABLE asset_ports (
  asset_id uuid NOT NULL REFERENCES registry_assets (asset_id) ON DELETE CASCADE,
  port_id text NOT NULL,
  domain text NOT NULL CHECK (domain IN ('hydraulic', 'electrical', 'mechanical', 'monitoring')),
  PRIMARY KEY (asset_id, port_id)
);

CREATE TABLE asset_connections (
  connection_id uuid PRIMARY KEY,
  source_asset_id uuid NOT NULL REFERENCES registry_assets (asset_id),
  source_port_id text,
  target_asset_id uuid NOT NULL REFERENCES registry_assets (asset_id),
  target_port_id text,
  connection_type text NOT NULL CHECK (connection_type IN ('contains', 'hydraulic_connects', 'electrical_connects', 'mechanical_connects', 'monitors', 'serves', 'depends_on', 'located_on')),
  directionality text NOT NULL CHECK (directionality IN ('directed', 'bidirectional')),
  design_parameters jsonb NOT NULL CHECK (jsonb_typeof(design_parameters) = 'object'),
  provenance text NOT NULL,
  FOREIGN KEY (source_asset_id, source_port_id) REFERENCES asset_ports (asset_id, port_id),
  FOREIGN KEY (target_asset_id, target_port_id) REFERENCES asset_ports (asset_id, port_id),
  CHECK (connection_type NOT LIKE '%\_connects' OR (source_port_id IS NOT NULL AND target_port_id IS NOT NULL))
);

CREATE TABLE sensors (
  sensor_id uuid PRIMARY KEY,
  station_asset_id uuid NOT NULL REFERENCES registry_assets (asset_id),
  monitored_asset_id uuid NOT NULL REFERENCES registry_assets (asset_id),
  metric_code text NOT NULL,
  unit text NOT NULL,
  sampling_interval_s integer NOT NULL CHECK (sampling_interval_s > 0),
  provenance text NOT NULL,
  schema_version text NOT NULL
);

CREATE TABLE simulation_runs (
  simulation_run_id uuid PRIMARY KEY,
  case_id text NOT NULL CHECK (case_id = 'HG-001'),
  dataset_version text NOT NULL,
  scenario_id text NOT NULL CHECK (scenario_id ~ '^SCN-[0-9]{3}$'),
  scenario_name text NOT NULL,
  dispatch_mode text NOT NULL CHECK (dispatch_mode IN ('water_priority', 'grid_priority', 'hybrid', 'manual')),
  manual_pump_fraction double precision CHECK (manual_pump_fraction BETWEEN 0 AND 1),
  start_utc timestamptz NOT NULL,
  end_utc timestamptz NOT NULL,
  duration_hours integer NOT NULL CHECK (duration_hours BETWEEN 1 AND 72),
  step_seconds integer NOT NULL CHECK (step_seconds = 3600),
  status text NOT NULL CHECK (status = 'valid'),
  provenance text NOT NULL CHECK (provenance = 'calculated'),
  engine_version text NOT NULL,
  code_sha256 char(64) NOT NULL,
  input_hashes jsonb NOT NULL,
  forcing_ref text NOT NULL,
  solvers jsonb NOT NULL,
  request jsonb NOT NULL,
  initial_state jsonb NOT NULL,
  final_state jsonb NOT NULL,
  summary jsonb NOT NULL,
  kpis jsonb NOT NULL,
  validation jsonb NOT NULL,
  limitations jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  event_published_at timestamptz,
  CHECK (end_utc = start_utc + make_interval(hours => duration_hours))
);
CREATE INDEX simulation_runs_lookup_idx ON simulation_runs (scenario_id, start_utc, duration_hours, dispatch_mode);

CREATE TABLE simulation_steps (
  simulation_run_id uuid NOT NULL REFERENCES simulation_runs (simulation_run_id) ON DELETE CASCADE,
  step_index integer NOT NULL CHECK (step_index >= 0),
  timestamp_utc timestamptz NOT NULL,
  interval_end_utc timestamptz NOT NULL,
  upper_storage_end_m3 double precision NOT NULL CHECK (upper_storage_end_m3 >= 0),
  lower_storage_end_m3 double precision NOT NULL CHECK (lower_storage_end_m3 >= 0),
  hydro_power_w double precision NOT NULL CHECK (hydro_power_w >= 0),
  solar_ac_w double precision NOT NULL CHECK (solar_ac_w >= 0),
  pump_power_w double precision NOT NULL CHECK (pump_power_w >= 0),
  import_w double precision NOT NULL CHECK (import_w >= 0),
  export_w double precision NOT NULL CHECK (export_w >= 0),
  unserved_w double precision NOT NULL CHECK (unserved_w >= 0),
  record jsonb NOT NULL,
  PRIMARY KEY (simulation_run_id, step_index),
  CHECK (interval_end_utc = timestamp_utc + interval '1 hour'),
  CHECK (NOT (import_w > 0 AND export_w > 0))
);

CREATE TABLE metric_records (
  simulation_run_id uuid NOT NULL REFERENCES simulation_runs (simulation_run_id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES registry_assets (asset_id),
  step_index integer NOT NULL CHECK (step_index >= 0),
  timestamp_utc timestamptz NOT NULL,
  metric_code text NOT NULL,
  value double precision,
  unit text NOT NULL,
  quality_flag text NOT NULL CHECK (quality_flag IN ('good', 'suspect', 'bad', 'missing', 'estimated', 'out_of_range')),
  provenance text NOT NULL,
  case_id text NOT NULL,
  scenario_id text NOT NULL,
  dataset_version text NOT NULL,
  schema_version text NOT NULL,
  PRIMARY KEY (simulation_run_id, asset_id, metric_code, step_index),
  CHECK ((value IS NULL) = (quality_flag = 'missing'))
);
CREATE INDEX metric_records_asset_idx ON metric_records (asset_id, metric_code, timestamp_utc);

CREATE TABLE comparisons (
  comparison_id uuid PRIMARY KEY,
  request jsonb NOT NULL,
  identical_inputs boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE comparison_runs (
  comparison_id uuid NOT NULL REFERENCES comparisons (comparison_id) ON DELETE CASCADE,
  dispatch_mode text NOT NULL,
  simulation_run_id uuid NOT NULL REFERENCES simulation_runs (simulation_run_id),
  PRIMARY KEY (comparison_id, dispatch_mode)
);
