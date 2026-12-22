-- Project Studio (HG-PDS v1.0): independent projects, immutable versions, uploads, validation, assumptions, jobs.
-- HG-001 becomes the built-in project; all existing rows are attached to it without modification of their content.

CREATE TABLE projects (
  project_id uuid PRIMARY KEY,
  project_code text NOT NULL UNIQUE CHECK (project_code ~ '^[A-Z]{2,4}-[0-9]{3}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  data_mode text NOT NULL CHECK (data_mode IN ('synthetic', 'measured', 'mixed')),
  source text NOT NULL CHECK (source IN ('builtin', 'upload', 'duplicate')),
  builtin boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('draft', 'uploaded', 'validating', 'review_required', 'validated', 'twin_ready')),
  location jsonb,
  duplicated_from uuid REFERENCES projects (project_id),
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

CREATE TABLE project_files (
  file_id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects (project_id),
  filename text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 text NOT NULL,
  object_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('accepted', 'rejected', 'partial')),
  rejection text,
  dataset_paths text[] NOT NULL DEFAULT '{}',
  uploaded_by text,
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_files_project ON project_files (project_id, uploaded_at DESC);

-- Draft workspace: one current normalised dataset per kit path (replacement keeps the earlier file in project_files).
CREATE TABLE project_datasets (
  project_id uuid NOT NULL REFERENCES projects (project_id),
  path text NOT NULL,
  file_id uuid NOT NULL REFERENCES project_files (file_id),
  source text NOT NULL,
  format text NOT NULL,
  content jsonb NOT NULL,
  row_count integer,
  sha256 text NOT NULL,
  findings jsonb NOT NULL DEFAULT '[]',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, path)
);

CREATE TABLE assumption_approvals (
  project_id uuid NOT NULL REFERENCES projects (project_id),
  parameter text NOT NULL,
  value jsonb NOT NULL,
  unit text,
  justification text NOT NULL,
  approved_by text,
  approved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, parameter)
);

CREATE TABLE validation_reports (
  report_id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects (project_id),
  inputs_sha256 text NOT NULL,
  ready boolean NOT NULL,
  findings jsonb NOT NULL,
  required_assumptions jsonb NOT NULL,
  summary jsonb NOT NULL,
  counts jsonb NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX validation_reports_project ON validation_reports (project_id, created_at DESC);

CREATE TABLE project_versions (
  version_id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects (project_id),
  version_number integer NOT NULL CHECK (version_number >= 1),
  label text NOT NULL,
  normalized_sha256 text NOT NULL,
  bundle jsonb,                 -- NULL only for the built-in HG-001 version (engine reads data/synthetic)
  bundle_sha256 text,
  approvals jsonb NOT NULL DEFAULT '{}',
  report_id uuid REFERENCES validation_reports (report_id),
  dataset_hashes jsonb NOT NULL DEFAULT '{}',
  summary jsonb NOT NULL DEFAULT '{}',
  registry_dataset_version text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, version_number)
);

-- Frozen versions are immutable: results must stay reproducible.
CREATE FUNCTION project_versions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'project versions are immutable'; END IF;
  IF NEW.bundle IS DISTINCT FROM OLD.bundle OR NEW.normalized_sha256 <> OLD.normalized_sha256 OR NEW.approvals <> OLD.approvals
     OR NEW.version_number <> OLD.version_number OR NEW.project_id <> OLD.project_id THEN
    RAISE EXCEPTION 'project versions are immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER project_versions_immutable BEFORE UPDATE OR DELETE ON project_versions
  FOR EACH ROW EXECUTE FUNCTION project_versions_immutable();

CREATE TABLE simulation_jobs (
  job_id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects (project_id),
  version_id uuid NOT NULL REFERENCES project_versions (version_id),
  kind text NOT NULL CHECK (kind IN ('run', 'comparison')),
  request jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  stage text,
  progress real NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 1),
  logs jsonb NOT NULL DEFAULT '[]',
  error text,
  result_run_ids uuid[] NOT NULL DEFAULT '{}',
  comparison_id uuid,
  cancel_requested boolean NOT NULL DEFAULT false,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX simulation_jobs_queue ON simulation_jobs (status, created_at);
CREATE INDEX simulation_jobs_project ON simulation_jobs (project_id, created_at DESC);

-- Registry: one row set per project version (asset codes are engine slots, unique within a case only).
ALTER TABLE registry_assets DROP CONSTRAINT registry_assets_asset_code_key;
ALTER TABLE registry_assets DROP CONSTRAINT registry_assets_case_id_check;
ALTER TABLE registry_assets ADD CONSTRAINT registry_assets_case_code UNIQUE (case_id, asset_code);
ALTER TABLE registry_assets ADD CONSTRAINT registry_assets_case_id_format CHECK (case_id ~ '^[A-Z]{2,4}-[0-9]{3}(/v[0-9]+)?$');

ALTER TABLE simulation_runs DROP CONSTRAINT simulation_runs_case_id_check;
ALTER TABLE simulation_runs ADD CONSTRAINT simulation_runs_case_id_format CHECK (case_id ~ '^[A-Z]{2,4}-[0-9]{3}$');
ALTER TABLE simulation_runs ADD COLUMN project_id uuid REFERENCES projects (project_id);
ALTER TABLE simulation_runs ADD COLUMN version_id uuid REFERENCES project_versions (version_id);
ALTER TABLE comparisons ADD COLUMN project_id uuid REFERENCES projects (project_id);
ALTER TABLE uploads ADD COLUMN project_id uuid REFERENCES projects (project_id);
ALTER TABLE assistant_conversations ADD COLUMN project_id uuid REFERENCES projects (project_id);

-- Built-in HG-001 project and version 1 (bundle NULL = data/synthetic, the existing approved demo).
INSERT INTO projects (project_id, project_code, name, description, data_mode, source, builtin, status, location)
VALUES ('6f1c9d2e-0001-5000-8000-000000000001', 'HG-001', 'HG-001 synthetic demonstration',
        'Built-in approved synthetic demo (Mulshi–Tamhini-inspired, fictional). Read-only.', 'synthetic', 'builtin', true, 'twin_ready',
        '{"anchor_lon_lat": [73.45, 18.5], "timezone": "Asia/Kolkata"}');
INSERT INTO project_versions (version_id, project_id, version_number, label, normalized_sha256, bundle, bundle_sha256, summary,
                              registry_dataset_version)
VALUES ('6f1c9d2e-0001-5000-8000-0000000000a1', '6f1c9d2e-0001-5000-8000-000000000001', 1, 'built-in', 'data/synthetic', NULL, NULL,
        '{"note": "Built-in configuration (data/synthetic); see HG-PDS export for the equivalent kit"}', 'HG001-assets-v1.0.0');

UPDATE simulation_runs SET project_id = '6f1c9d2e-0001-5000-8000-000000000001', version_id = '6f1c9d2e-0001-5000-8000-0000000000a1'
 WHERE case_id = 'HG-001';
ALTER TABLE simulation_runs ALTER COLUMN project_id SET NOT NULL;
UPDATE comparisons SET project_id = '6f1c9d2e-0001-5000-8000-000000000001';
CREATE INDEX simulation_runs_project ON simulation_runs (project_id, created_at DESC);
