-- 0002 (M6): simulated observations, detector anomalies, inspection imagery metadata and AI assessments.
-- Run-derived rows cascade with their run (demo reset); inspection imagery is independent of runs.

ALTER TABLE simulation_runs ADD COLUMN detection_evaluation jsonb;

CREATE TABLE sensor_observations (
  observation_id uuid PRIMARY KEY,
  simulation_run_id uuid NOT NULL REFERENCES simulation_runs (simulation_run_id) ON DELETE CASCADE,
  sensor_id uuid NOT NULL REFERENCES sensors (sensor_id),
  asset_id uuid NOT NULL REFERENCES registry_assets (asset_id),
  step_index integer NOT NULL CHECK (step_index >= 0),
  timestamp_utc timestamptz NOT NULL,
  received_at_utc timestamptz NOT NULL,
  sequence_number integer NOT NULL,
  metric_code text NOT NULL,
  observed_value double precision,
  unit text NOT NULL,
  quality_flag text NOT NULL CHECK (quality_flag IN ('good', 'suspect', 'bad', 'missing', 'estimated', 'out_of_range')),
  provenance text NOT NULL CHECK (provenance = 'simulated_observation'),
  dataset_version text NOT NULL,
  UNIQUE (simulation_run_id, sensor_id, step_index),
  CHECK ((observed_value IS NULL) = (quality_flag = 'missing'))
);
CREATE INDEX sensor_observations_asset_idx ON sensor_observations (simulation_run_id, asset_id, metric_code, step_index);

CREATE TABLE anomalies (
  anomaly_id uuid PRIMARY KEY,
  simulation_run_id uuid NOT NULL REFERENCES simulation_runs (simulation_run_id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES registry_assets (asset_id),
  phase_id smallint NOT NULL CHECK (phase_id BETWEEN 1 AND 4),
  category text NOT NULL,
  anomaly_type text NOT NULL CHECK (anomaly_type IN ('point', 'contextual', 'collective')),
  severity text NOT NULL CHECK (severity IN ('minor', 'moderate', 'major', 'critical')),
  start_step integer NOT NULL,
  end_step integer NOT NULL,
  detected_step integer NOT NULL,
  onset_utc timestamptz NOT NULL,
  detected_utc timestamptz NOT NULL,
  end_utc timestamptz NOT NULL,
  confidence text NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
  record jsonb NOT NULL,
  CHECK (start_step <= end_step AND start_step <= detected_step)
);
CREATE INDEX anomalies_run_idx ON anomalies (simulation_run_id, start_step);

CREATE TABLE inspection_images (
  image_id uuid PRIMARY KEY,
  asset_id uuid NOT NULL REFERENCES registry_assets (asset_id),
  image_type text NOT NULL CHECK (image_type IN ('RGB', 'thermal', 'aerial')),
  timestamp_utc timestamptz NOT NULL,
  object_uri text NOT NULL,
  checksum_sha256 char(64) NOT NULL,
  provenance text NOT NULL,
  metadata jsonb NOT NULL,
  annotation jsonb NOT NULL,
  analysis jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inspection_images_asset_idx ON inspection_images (asset_id);

CREATE TABLE ai_assessments (
  assessment_id uuid PRIMARY KEY,
  simulation_run_id uuid NOT NULL REFERENCES simulation_runs (simulation_run_id) ON DELETE CASCADE,
  question text NOT NULL,
  step_index integer NOT NULL,
  confidence_level text NOT NULL CHECK (confidence_level IN ('low', 'medium', 'high')),
  llm_used boolean NOT NULL,
  record jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_assessments_run_idx ON ai_assessments (simulation_run_id, created_at DESC);
