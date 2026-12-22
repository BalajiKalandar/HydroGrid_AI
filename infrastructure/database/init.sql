-- Fresh-volume bootstrap only. From M3 the API migration runner (apps/api/migrations) owns the schema.
CREATE EXTENSION IF NOT EXISTS postgis;
-- pgvector: enabled by API migration 0003 (works for fresh and existing volumes); see ADR 0009.
