-- Fresh-volume bootstrap only. From M3 the API migration runner (apps/api/migrations) owns the schema.
CREATE EXTENSION IF NOT EXISTS postgis;
-- pgvector is deferred by user decision; enable it in a future migration.
