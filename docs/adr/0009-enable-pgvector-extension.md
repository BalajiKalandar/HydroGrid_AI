# ADR 0009: Enable the pgvector extension (RAG still not implemented)

Date: 2026-12-22. Status: accepted by explicit user instruction. Supersedes the pgvector deferral in
[ADR 0004](0004-compose-stack-and-deferred-pgvector.md); everything else in ADR 0004 stands.

## Context

ADR 0004 deferred pgvector after the original custom Debian image failed to install
`postgresql-16-pgvector` (HTTP/archive/certificate errors during `apt-get`). The stack moved to the cached
`postgis/postgis:16-3.7-alpine` image, which does not ship pgvector. Alpine's own pgvector package targets
Alpine's PostgreSQL, not the `/usr/local` server build in this image, so it cannot be used. On 2026-12-22
Alpine package mirrors and GitHub were reachable from Docker again.

## Decision

- `infrastructure/docker/db.Dockerfile` builds on the **same pinned digest** and compiles pgvector **0.8.0**
  from the GitHub source archive, verified against SHA-256
  `867a2c328d4928a5a9d6f052cd3bc78c7d60228a9b914ad32aa3db88e9de27b0`; build tools are removed afterwards.
  `with_llvm=no` (no JIT bitcode) and `OPTFLAGS=""` (portable, no `-march=native`).
- Compose `db` builds this image (tag `hydrogrid/db:16-3.7-pgvector0.8.0`). Still one database service.
- API migration `0003_pgvector_extension.sql` runs `CREATE EXTENSION IF NOT EXISTS vector`. A migration, not
  the init script, so existing volumes are upgraded too (init scripts only run on a fresh volume).
- Only the extension is enabled. No embedding tables, embedding model, dimensions or RAG pipeline are added;
  those come with the feature that uses them (provider and dimensions remain undecided).

## Consequences

- Same PostgreSQL 16.15 / PostGIS 3.7.0 server and data directory format: existing volumes keep their data;
  rebuilding the `db` image does not require removing volumes.
- The API now **requires** the HydroGrid db image: on a database without pgvector, migration 0003 fails and the
  API does not start (explicit failure, no silent fallback). Acceptance A1 requires schema ≥ 3.
- First `docker compose up --build` needs network access to the Alpine mirrors and GitHub (≈90 s build); later
  builds use the layer cache. An offline machine needs the built image transferred from a trusted source.
- Verified 2026-12-22: existing-volume upgrade (schema 2 → 3, data kept), API integration tests 15/15
  (including vector distance and HNSW index), clean-start stack with fresh volumes and acceptance 13/13.
