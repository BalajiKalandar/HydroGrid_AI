-- 0007: Chunks of uploaded text files for a separate, clearly labelled search. Never joined with knowledge_chunks and
-- never given to the assistant (unverified, possibly adversarial content).
CREATE TABLE upload_chunks (
  upload_id uuid NOT NULL REFERENCES uploads (upload_id) ON DELETE CASCADE,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  body text NOT NULL,
  embedding vector(384) NOT NULL,
  embedding_model text NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', body)) STORED,
  PRIMARY KEY (upload_id, ordinal)
);
CREATE INDEX upload_chunks_tsv ON upload_chunks USING gin (tsv);
