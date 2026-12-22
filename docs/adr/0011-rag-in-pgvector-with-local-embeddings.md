# ADR 0011: Engineering knowledge RAG in the existing pgvector database, with local embeddings

Date: 2026-12-22. Status: accepted (routine implementation decision under the B4–B8 brief; no new service,
no paid dependency). Builds on [ADR 0009](0009-enable-pgvector-extension.md), which enabled pgvector.

## Context

The assistant could cite run evidence but not the approved specifications, safety constraints, ADRs or
decisions. The B4 brief required: ingestion of those documents with provenance, separation of current and
superseded decisions, idempotent and incremental indexing, hybrid retrieval with filters and stable
citations, a lightweight local embedding model and no separate vector database. It also required that no
secret can enter the index and that retrieved text is treated as untrusted data.

## Decision

- **Ownership follows ADR 0001/0007.** Intelligence parses, chunks and embeds (`app/rag/`). The API owns
  persistence and search: migration `0004_knowledge_index.sql` adds `knowledge_documents`,
  `knowledge_chunks` (`vector(384)`, HNSW cosine, generated `tsvector`, GIN) and `knowledge_index_runs`.
  - The API asks intelligence for a corpus delta (`POST /knowledge/corpus`) and query embeddings
    (`POST /knowledge/embed`). No third service and no second database.
- **Corpus is an allowlist** (`app/rag/sources.json`), not a directory crawl:
  - specifications, the closed-loop constraints, AGENTS.md, architecture, ADRs, decisions, BACKEND_API,
    KNOWN_ISSUES, progress and acceptance documents, phase and AI READMEs;
  - the synthetic scenario catalogue, rendered to one section per scenario.
- **Secret screening.**
  - Deny globs: `.env*`, `*secret*`, `*credential*`, keys and certificates, `node_modules`, `.git`.
  - Content rules for API-key shapes, private-key blocks, URLs with credentials and assigned secrets.
  - A rejected file is reported by path and rule only, never by value.
- **Status labels.**
  - Every document and chunk is labelled `current_approved`, `current`, `proposed`, `historical` or
    `superseded`.
  - The label comes from the document's own status line ("Superseded in part by ADR 0004" makes it
    historical; "superseded by" makes it superseded).
  - Section overrides in the manifest cover specific cases: the pre-DR-001 surrogate findings are
    superseded by DR-001, and the pgvector deferral in ADR 0004 is superseded by ADR 0009.
- **Chunking is section-aware** (`sections-v1`).
  - Chunks split at Markdown headings and keep the heading path.
  - Long sections are split on sentences at 1 200 characters; split tables repeat their header.
  - Chunk IDs are UUIDv5 of path, heading, ordinal and chunk hash, so they are stable for unchanged text.
- **Incremental index.**
  - The index key of each document hashes its content hash, the chunker version, the embedding model and
    its chunk statuses.
  - Only documents whose key changed are re-embedded and replaced, in one transaction. Removed documents
    are deleted.
  - A repeat run writes nothing.
- **Embeddings.**
  - fastembed 0.10.0 runs `BAAI/bge-small-en-v1.5` (MIT licence, ONNX on CPU, 384 dimensions, no API
    key).
  - The model is downloaded at image build into `/opt/hydrogrid/models`; at runtime it is offline
    (`HF_HUB_OFFLINE=1`).
  - `HG_EMBEDDING_PROVIDER=hashing` selects a deterministic lexical embedder for tests and minimal
    environments. Results say which model produced them, and a model change forces a full re-index.
- **Retrieval is hybrid.**
  - Cosine-vector and full-text candidate lists (40 each) are fused by reciprocal rank (k = 60).
  - The fused score is multiplied by a small status weight (1.0 / 0.97 / 0.95 / 0.92 / 0.88) that only
    breaks ties.
  - Superseded chunks are excluded unless `include_superseded=true`.
  - Filters: phase, source type, status and path prefix.
  - Every result is a citation (chunk ID, path, section, revision, status, `superseded_by`) and carries
    `untrusted_content: true`.

## Consequences

- The intelligence image grows to about 3.0 GB, from the ONNX runtime and the 133 MB model.
- A first full index of about 240 chunks takes about 30–40 s on a laptop CPU. The API builds it lazily on
  the first search, or on demand through `POST /api/knowledge/reindex`.
- Retrieval quality is measured, not claimed: see the B8 evaluation in BACKEND_PROGRESS.md.
- Dense paragraphs that mix several limits can rank below broader sections. Smaller chunks are a possible
  later change, and the chunker version in the index key makes that a clean re-index.
- Retrieved text is data. The assistant's prompts wrap it as untrusted evidence, and no instruction inside
  a document can change tools, limits or approvals.
