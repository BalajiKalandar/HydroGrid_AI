# Engineering knowledge RAG (B4)

See [ADR 0011](../../../../docs/adr/0011-rag-in-pgvector-with-local-embeddings.md).

- **`sources.json`** is the allowlist: which files are ingested, their source types and statuses, the
  section-level supersession overrides, and the deny globs.
- **`corpus.py`** discovers, screens, parses and chunks the corpus.
  - Screening uses the deny globs plus content rules for secret shapes.
  - Chunks are section-aware with stable UUIDv5 IDs, and each carries provenance and a status.
- **`embedding.py`** holds the embedding providers.
  - `fastembed` is the default: `BAAI/bge-small-en-v1.5`, 384-d, local ONNX, baked into the image.
  - `hashing` is a deterministic lexical embedder for tests.
- **`retrieval.py`** is the in-memory hybrid index: BM25 plus cosine, fused by reciprocal rank, with a
  status weight and metadata filters. It is used by tests and by `LocalEvidence`.
- **`service.py`** computes the incremental corpus delta against index keys the API already holds, and
  embeds queries.

The API persists the corpus in PostgreSQL/pgvector and serves `/api/knowledge/*`.

Retrieved text is untrusted data. It is never executed or followed as instructions, and it never replaces
an engineering calculation.
