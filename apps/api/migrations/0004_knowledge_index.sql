-- 0004 (B4): engineering knowledge index for RAG in the existing PostgreSQL + pgvector database.
-- Documents and section-aware chunks are produced (and embedded locally, 384-d) by the intelligence
-- service from an allowlisted, secret-screened corpus; the API owns persistence and retrieval.
CREATE TABLE knowledge_documents (
  document_id uuid PRIMARY KEY,
  path text NOT NULL UNIQUE,
  title text NOT NULL,
  source_type text NOT NULL,
  status text NOT NULL CHECK (status IN ('current_approved', 'current', 'proposed', 'historical', 'superseded')),
  superseded_by text,
  phases text[] NOT NULL DEFAULT '{}',
  revision text NOT NULL,
  content_hash text NOT NULL,
  index_key text NOT NULL,
  embedding_model text NOT NULL,
  provenance jsonb NOT NULL,
  chunk_count integer NOT NULL CHECK (chunk_count >= 0),
  indexed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE knowledge_chunks (
  chunk_id uuid PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES knowledge_documents (document_id) ON DELETE CASCADE,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  section_path text[] NOT NULL,
  section text NOT NULL,
  body text NOT NULL,
  content_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('current_approved', 'current', 'proposed', 'historical', 'superseded')),
  superseded_by text,
  status_note text,
  phases text[] NOT NULL DEFAULT '{}',
  source_type text NOT NULL,
  embedding vector(384) NOT NULL,
  embedding_model text NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', section || ' ' || body)) STORED,
  UNIQUE (document_id, ordinal)
);
CREATE INDEX knowledge_chunks_embedding_idx ON knowledge_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX knowledge_chunks_tsv_idx ON knowledge_chunks USING gin (tsv);
CREATE INDEX knowledge_chunks_status_idx ON knowledge_chunks (status, source_type);

-- One row per re-index request: what changed, what was rejected by the screen (paths and rule names only).
CREATE TABLE knowledge_index_runs (
  index_run_id uuid PRIMARY KEY,
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL,
  report jsonb NOT NULL
);
