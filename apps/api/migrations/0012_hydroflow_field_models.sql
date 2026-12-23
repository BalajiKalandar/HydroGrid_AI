-- HydroFlow C8: POD+GPR field models (ids 'pod-…') share hydroflow_models with the scalar surrogates ('gpr-…').
-- Forward-only: widen the id check; existing rows are unaffected.
ALTER TABLE hydroflow_models DROP CONSTRAINT hydroflow_models_model_id_check;
ALTER TABLE hydroflow_models ADD CONSTRAINT hydroflow_models_model_id_check CHECK (model_id ~ '^(gpr|pod)-[0-9a-f]{12}$');
