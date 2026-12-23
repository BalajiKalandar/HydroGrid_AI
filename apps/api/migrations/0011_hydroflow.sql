-- HydroFlow Intelligence (C7): persisted CFD evidence, surrogate models and optimisation studies.
-- The API owns persistence; the optional worker only computes. Additive and forward-only.
-- Provenance is explicit on every row: cfd_solved (OpenFOAM, gates recorded), surrogate_predicted (GPR, with uncertainty),
-- reference_pack (precomputed CFD shipped with the repository). Nothing here is measured plant data.

CREATE TABLE hydroflow_cases (
  case_id            text PRIMARY KEY CHECK (case_id ~ '^r-[0-9a-f]{12}$'),
  tag                text NOT NULL CHECK (tag IN ('manual', 'doe', 'verification', 'mesh_study')),
  inputs             jsonb NOT NULL,
  mesh_level         integer NOT NULL CHECK (mesh_level BETWEEN 0 AND 2),
  iterations         integer NOT NULL CHECK (iterations > 0),
  status             text NOT NULL CHECK (status IN ('queued', 'running', 'accepted', 'rejected', 'failed', 'cancelled')),
  stage              text,
  reason             text,
  summary            jsonb,                 -- performance, checks, cavitation screening, gates, mesh quality, wall time
  case_input_sha256  text,
  geometry_sha256    text,
  result_object_key  text,                  -- MinIO (bucket hydrogrid-hydroflow) once the case is terminal
  fields_object_key  text,
  provenance         text NOT NULL DEFAULT 'cfd_solved' CHECK (provenance IN ('cfd_solved', 'reference_pack')),
  requested_by       text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hydroflow_cases_tag_status ON hydroflow_cases (tag, status);

CREATE TABLE hydroflow_models (
  model_id      text PRIMARY KEY CHECK (model_id ~ '^gpr-[0-9a-f]{12}$'),
  summary       jsonb NOT NULL,             -- metrics vs predeclared targets, OOD rule, split hash, training case ids count
  deployable    boolean NOT NULL,
  requested_by  text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE hydroflow_studies (
  study_id       text PRIMARY KEY CHECK (study_id ~ '^s-[0-9a-f]{12}$'),
  kind           text NOT NULL CHECK (kind IN ('optimise', 'allocate')),
  model_id       text NOT NULL REFERENCES hydroflow_models (model_id),
  request        jsonb NOT NULL,
  result         jsonb NOT NULL,
  verification   jsonb,                     -- independent CFD check of the candidate (worker case id, solved vs predicted)
  -- Human decision on the advisory recommendation. HydroFlow never actuates equipment.
  decision       text CHECK (decision IN ('accepted_for_review', 'rejected')),
  decision_note  text,
  decided_by     text,
  decided_at     timestamptz,
  requested_by   text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
