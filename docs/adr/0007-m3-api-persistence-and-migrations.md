# ADR 0007: M3 API persistence, versioned migrations and persist-before-publish

Date: 2026-12-21. Status: implementation decision within approved M3 scope.

## Context
Spec 07 requires API persistence with migrations (not init-only), shared contracts, run, state,
scenario and comparison endpoints, and results persisted before MQTT events. The API owns
persistence; Python owns simulation. init.sql only runs on a fresh volume and had created an
empty v0 `assets` placeholder.

## Decision
- Plain SQL migrations in apps/api/migrations, applied by a small runner (src/db/migrate.ts) at
  API startup and via `pnpm migrate`: one transaction per file, advisory lock, recorded SHA-256
  (line endings normalised). The API refuses to start if an applied migration changed or is
  missing on disk. drizzle-orm stays unused; no schema DSL is introduced. init.sql now only
  enables PostGIS. The empty v0 table is renamed `legacy_assets_v0`, not dropped.
- Registry is fetched from the intelligence `/registry` endpoint, validated with shared Zod
  contracts and loaded in one transaction into PostGIS (EPSG:32643) with relational ports,
  connections and sensors. A dataset version is immutable: a different identity hash under the
  same version is a 409 conflict. GeoJSON exchange is transformed to EPSG:4326 on read.
- Simulation results are validated against `v1.simulationResult` and stored atomically (run,
  steps as typed columns plus JSONB record, canonical metric records). Run IDs are deterministic,
  so identical requests are idempotent. KPIs are derived once and stored with the run.
- MQTT `hydrogrid/HG-001/simulation/runs/{id}` is published only after commit (QoS 1). A broker
  failure leaves `event_published_at` NULL and the run intact; `POST /api/runs/:id/publish`
  retries. No outbox table or background retry yet.
- Comparisons run each mode through the same path and record `identical_inputs` (initial
  state, forcing, input hashes and engine code all equal).

## Consequences
Schema changes now require a new numbered migration. Table partitioning, an outbox/retry
worker, authentication and MQTT telemetry replay remain future work. `@types/pg` 8.23.1 is the
only new (dev) dependency.
