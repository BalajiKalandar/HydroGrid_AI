-- 0003: enable pgvector for future retrieval (RAG) storage. Requires the HydroGrid db image (infrastructure/docker/db.Dockerfile).
-- Extension only: no embedding tables are created until a feature uses them. Fails loudly on an image without pgvector.
CREATE EXTENSION IF NOT EXISTS vector;
