# Development status

## DR-001 pumping energy — 2026-12-22 (branch `fix/dr-001-pumping-energy`, awaiting integration and approval)

Approved as Option B + E1.
- **Pumping.** Distribution and irrigation pumping are computed from the dynamic lift. They are separate
  loads, about 1.18 MW mean in normal operation, up from a 0.24 MW surrogate.
- **E1.** Pumped deliveries are limited to the pumping power served. A grid outage now stops pumped
  supply and records the shortfall.
- **Verification.** WNTR agrees with the engine to 1e-4.
- **Unchanged.** No capacity changed. All four modes and the safety rules are unchanged.
- **Results.** All suites pass, and clean-start acceptance passes 13/13.

Details in [BACKEND_PROGRESS.md](BACKEND_PROGRESS.md).

## Backend B3b track — 2026-12-22

Opt-in steady-state hydraulic verification (`hydraulic_network: true`, WNTR 1.5.0) of the committed supply on a
provisional network: required pump lifts, pumping power, zone pressures, pressure-dependent leakage, with breaches
reported, never corrected. Non-convergence rejects the run (no fallback). Its finding (pumping about 5x the
30 m surrogate) is resolved by DR-001 above. Details in [BACKEND_PROGRESS.md](BACKEND_PROGRESS.md).

## Backend B3a track — 2026-12-22

Opt-in AC load-flow verification (`ac_load_flow: true`, pandapower 3.5.6) on a provisional representative
network: per-step voltages, branch loading, AC losses and point-of-connection exchange, with breaches
reported, never corrected. Non-convergence rejects the run (no fallback). WNTR hydraulics not started.
Details in [BACKEND_PROGRESS.md](BACKEND_PROGRESS.md).

## Backend B2 track — 2026-12-22

Causal 24 h synthetic forecasts (`POST /api/runs/:runId/forecast`) with fixed-mode advisory dispatch
ranking, assistant forecast evidence and future-erasure tests. Advisory only; nothing persisted or
actuated. Details in [BACKEND_PROGRESS.md](BACKEND_PROGRESS.md).

## Backend B1 track — 2026-12-22

Optional LangChain/LangGraph assistant on `feature/backend-intelligence` preserves deterministic
fallback, citations and approval-gated engineering actions. Anthropic selected, shared integration
approved/implemented; live Anthropic inference verified 2026-12-22. See [BACKEND_PROGRESS.md](BACKEND_PROGRESS.md) for tests
and [BACKEND_API.md](BACKEND_API.md) for the backward-compatible frontend handoff.

## pgvector enabled — 2026-12-22

By user instruction pgvector is no longer deferred ([ADR 0009](adr/0009-enable-pgvector-extension.md)). The `db`
service builds `infrastructure/docker/db.Dockerfile`: the same pinned PostGIS 3.7 Alpine image with pgvector 0.8.0
compiled from a checksum-verified source archive. API migration 0003 creates the extension, so existing volumes
upgrade in place. Verified on separate stacks (not the main development stack): existing volume schema 2 → 3 with
data kept; API integration tests 15/15 (vector distance and HNSW index); clean start with empty volumes, acceptance
**13/13** at schema v3. Only the extension is enabled; vector-backed RAG (embeddings, tables, retrieval) is still
not implemented. Older sections below describe pgvector as deferred; they are historical.

## M7 implementation update — 2026-12-22

M7 complete. All MVP milestones M0–M7 are implemented. Acceptance against spec 06 is automated
(`tools/acceptance`, standalone Compose project) and documented in [ACCEPTANCE.md](ACCEPTANCE.md):
on a clean start (real compose file, separate project, empty volumes, shifted ports; up in 41 s)
**13/13 checks passed**, including reset/repeat and the rendered UI; on the development stack 12
passed and reset was reported `verified_by_test` so user runs were not deleted. Identical requests
produced identical run IDs on both stacks. Presenter runbook: [DEMO.md](DEMO.md), with measured
numbers only.

Changes in M7: configurable API CORS origins (`CORS_ORIGINS`, needed for the clean-start UI);
visual check ports configurable; map alarm labels made legible (white on red, placed beside the
equipment cluster); README rewritten to the implemented state. A one-off 17.8 s request right after
a Docker Desktop restart did not reproduce (0.3 s warm); the runbook warms the engine first.

Verification: Python 87, API integration 15, contracts 8, web 7, visual check 12 screenshots / 0
issues, acceptance 13/13 (clean start). Remaining limits are listed in KNOWN_ISSUES.md.

## M6 implementation update — 2026-12-21

M6 complete with the user's choices: deterministic assistant now (LLM provider later) and
procedural inspection imagery. Every run now stores 2,880 simulated sensor observations per
48 h (60 registry sensors; unsimulated channels null/missing), rule-based detector alarms and
their scoring against ground truth. Across 10 scenarios × 3 automatic modes: zero false alarms;
leak detected 1 h after onset with the volume estimated within 0.4 %; grid outage at once;
transformer overload, turbine and pump unavailability detected when observable; faults with no
observable signature are reported as missed. 16 inspection images are in MinIO (bucket
hydrogrid-inspection) with annotations and analyzer output. The Central AI assistant answers
from the 12 evidence tools (forecast marked unavailable) with cited findings, hypothesis vs
confirmed causes, cross-phase impacts and approval-gated actions; it never sees injected events
or leak volumes. UI: phase Anomalies tabs (health, alarms, evidence chart, separate scoring),
Inspection tabs (images, boxes, analyzer vs label), Central AI question/answer with history;
the map shows leaks only from detector alarms. Decisions in
[ADR 0008](adr/0008-m6-detection-inspection-and-deterministic-assistant.md).

Verification (Docker): Python 87 passed (telemetry noise, null semantics, detections, a
truth-erasure test for detectors and assistant, inspection determinism, assistant schema and
citations); API integration 15 passed (migration 0002, monitoring storage and backfill, MinIO
sync with checksum, assistant route validation); contracts 8; web 7; headless visual check 12
screenshots, 0 issues (leak alarm on map, P4 anomalies/inspection, assistant answer reviewed).
Live: assistant answer in 0.05 s. M7 (integration, acceptance, demo rehearsal) is next.

## M5 implementation update — 2026-12-21

M5 complete (UI visual review pending). Comparisons have deterministic UUIDv5 IDs
(byte-compatible with Python, verified against registry IDs), keep the requested
mode order (first mode = baseline) and are listed via GET /api/comparisons.
POST /api/demo/seed prepares the fixed demo set: comparisons for high-solar
export vs recirculation (water vs grid), normal day (water/grid/hybrid) and
evening peak (water vs grid), plus single runs for the mandatory leak, drought and
heavy rainfall (10 runs, idempotent). Drought and heavy rainfall are not mode
comparisons because their safety rules override every mode (identical results);
on the high-solar day hybrid equals grid priority (April storage far above the
seasonal target). A test now fails if any demo comparison has two modes with
identical results.
POST /api/demo/reset deletes persisted simulation runs and comparisons only
(registry and schema untouched), requires the phrase `RESET HG-001 DEMO`, is off
unless ALLOW_DEMO_RESET=true (local Compose enables it), publishes an MQTT reset
event after commit and can reseed. The Operations screen adds demo prepare/reset
controls, a saved-comparison picker, Δ-versus-baseline columns and a deterministic
explanation computed only from KPIs (no LLM).

Verification (Docker): API integration 12 passed (adds UUIDv5 compatibility,
deterministic/ordered/listed comparisons, guarded reset with MQTT-after-commit and
idempotent reseed); web unit 6 passed; contracts 6 passed; web build passed. Live:
demo set prepared in 5.3 s; reset with a wrong phrase rejected (the live database
was not reset). M6 (leak/anomaly detection, inspection, AI evidence tools) is next.

## M4 implementation update — 2026-12-21

M4 implemented (visual review pending). The web app (http://127.0.0.1:5173) has the
seven approved screens sharing one selected run, hour and asset: Overview (Cesium
GIS of the 84 registry assets restyled by run state, asset panel, KPIs, storage and
power charts), P1 Watershed, P2 Generation, P3 Electrical (interactive single-line
diagram), P4 Water, Operations (mode comparison on identical inputs with KPI table
and overlay charts) and Central AI (evidence preview; LLM planned). Each phase
screen has Monitoring, Inspection, Anomalies and Decision Support tabs; inspection
and anomaly detection are explicitly marked planned (M6), the Anomalies tab lists
simulated scenario events as ground truth, and Decision Support shows the engine's
deterministic rule explanations. A shared hour timeline (play/step) drives every
view. Runs can be started from the UI and are persisted through the API.

GIS uses only local GeoJSON from the API: no basemap, terrain or Cesium ion token.
Cesium static files are served by a small Vite plugin (no new dependency). The web
package now imports types from @hydrogrid/contracts (workspace link).

Verification (Docker): web type-check and production build passed; 5 UI-logic
unit tests passed on real engine step fixtures (series, single-line state, GIS
overlay styles, reason mapping, IST formatting); dev server compiles every screen
module and serves Cesium assets; API CORS allows the UI origin. The rendered UI
was not inspected in a browser by the implementer (no browser tool available);
manual review is required. M5 (comparison polish and demo reset) is next.

## M3 implementation update — 2026-12-21

M3 complete. The Express API now owns persistence: versioned SQL migrations
(apps/api/migrations, checksum-verified, applied at startup), PostGIS registry
(84 assets in EPSG:32643 with ports, 124 connections, 60 sensors) loaded from the
intelligence `/registry` endpoint, and atomic storage of validated simulation runs,
steps and canonical metric records. Endpoints: /api/ready, /api/scenarios,
/api/registry/sync, /api/assets[/:id] (GeoJSON 4326), POST/GET /api/runs,
/api/runs/:id/{steps,state,metrics,publish}, POST/GET /api/comparisons. MQTT events
are published only after commit; broker failure is recorded and retryable.
Decisions in [ADR 0007](adr/0007-m3-api-persistence-and-migrations.md).

Verification (Docker): API integration suite 9 passed against real PostGIS,
intelligence and Mosquitto on a throwaway database (migration idempotence and drift
refusal, legacy table rename, registry idempotence and SRID, persist-before-publish
proved by the subscriber reading the committed row, idempotent replay, read
endpoints, rejected requests persist nothing, rollback on failed insert,
comparison with identical inputs, MQTT outage then retry). Contract tests 6
passed; Python 50 passed; API/web builds passed. The development database was
migrated to version 1 and the registry loaded. M4 (shared UI and GIS) is next.

## M2 implementation update — 2026-12-21

M2 complete. One deterministic hourly engine in services/intelligence/app/simulation
coordinates phase physics in app/phases (P1 reservoirs, P2 hydro/FPV and mode
allocation, P3 demand profiles and electrical balance, P4 supply, wastewater and
return pumps). Explicit transit ledger: pumped water reaches upper, turbine/spill
water reaches lower, one step later. Four modes are rule-based with shared safety
thresholds and caps; manual requests cannot bypass them. All ten scenarios have
configured events (turbine/pump trip, grid outage, transformer outage, leak) and
initial states; all pass in all four modes. FastAPI exposes
GET /simulation/scenarios and POST /simulation/runs (optional metric records);
nothing is persisted (M3). Registry accepted as representative MVP after solver
mapping. Decisions in [ADR 0006](adr/0006-m2-engine-dispatch-policy-and-fallback-solvers.md).

Key 48 h results (SCN-004 high solar): water_priority pumps 550,000 m³ using
95.9 MWh FPV output (recoverable ~63.8 MWh) with 325 MWh import; grid_priority
exports 253 MWh and pumps nothing. Nominal 177.2 MWh/MCM pumping, 113.0 MWh/MCM
generation, 63.8% round trip are tested.

Verification (Docker): Python suite 50 passed, adding 31 engine tests (physics
references, independent per-step water/electricity re-checks, transit continuity,
whole-run balance, modes, faults, outage, overload, leak, full/empty boundaries,
manual bounds, reproducibility, tamper rejection, metric contract, API); live
endpoint returns a validated 48 h run in ~0.9 s; M1 generation republished.
Electrical and water networks are labelled simplified fallbacks, not pandapower or
WNTR. M3 (API persistence, migrations, run/scenario endpoints) is next.

## M1 implementation update — 2026-12-21

M1 complete (registry acceptance still gated on M2 solver mapping). Deterministic
procedural terrain (100 m regional/engineering, 5 m basin DEMs), five prescribed
subcatchments verified by conditioned-D8 reachability (149.96 km², each within
0.2%), terrain-derived reservoir curves (max storage error 0.57%, area 1.1%),
84-asset representative registry (20 stations, 60 sensors, 124 typed edges with
domain-matched ports), 2024 warmup plus 2025 hourly pvlib weather and per-
subcatchment hydrology. `python -m app.generate` stages, validates and atomically
publishes data/generated/HG001-<input hash>/ with SHA-256 file manifest and
`current.json` pointer; reruns verify cached checksums.

Decisions (provisional, documented): `deep_loss_fraction_per_day` 0.001 → 0.04
so the normal year gives 41.4% runoff (155.1 MCM; approved band 30–55%, 40%
screening reference). Soil-limited dry-season ET caps actual ET near 650 mm of
1200 mm reference, so the spec's groundwater deep-loss term Ld closes the gap;
it is not calibrated to real data. Config manifest now uses verified canonical
JSON hashes (the case.json entry was stale). Registry manifest records counts and
a float-free identity hash.

Fixes: generator crashed writing failed-hydrology.json (NumPy bool); forcing now
returns native types and write_json converts NumPy values.

Verification (Docker, locked deps): Python suite 19 passed (adds manifest hash,
registry manifest, annual runoff screening with independent m³ water-balance
closure, NumPy failure-report tests); `pnpm test:contracts` 4 passed; API/web
image build (`pnpm build`) passed; full generation published and cached rerun
verified. M2–M7 are not implemented; M2 (shared engine) is next.

## M0 implementation update — 2026-12-21

M0 accepted: approved versioned case and L0 geography/weather/hydrology/demand/
telemetry/scenario inputs added; canonical Zod/Pydantic configuration, metrics,
bounded run requests and explicit legacy adapters added in existing locations.
Legacy fixture moved intact and both generator output hashes match exactly.
Config manifest records input hashes. Asset registry remains draft for M1.

Verification: Docker baseline 5 tests passed; Docker builds passed; updated API
and contracts typecheck passed; `pnpm test:contracts` passed 4 tests; Python suite
passed 9 tests. Final source checks used read-only source mounts into Docker test
containers (never host node_modules). A first whole-package mount failed to resolve
Linux dependencies; narrowed source mounts fixed the test harness.

M1 is next. M2–M7 are not implemented. Details in ADR 0005. Historical setup
snapshot below is retained for context; this milestone update takes precedence.

Updated and verified 2026-12-21. Scope: setup and containerization only.

## Current result

The user requested all services in Docker and explicitly deferred pgvector.
All six services now run through Docker Compose, with three application services
(web, api, intelligence) and three infrastructure services (db, minio, mqtt).
No host PostgreSQL installation was performed. Existing host application
processes were stopped by verified identity during the switch to containers.

| Service | Host address | Verification |
| --- | --- | --- |
| Web | http://127.0.0.1:5173 | HTTP 200; container healthy |
| API | http://127.0.0.1:3001/health | HTTP 200; phases endpoint reports planned; container healthy |
| Intelligence | http://127.0.0.1:8000/docs | HTTP 200; health passes; container healthy |
| PostgreSQL/PostGIS | localhost:5440 | Container healthy; authenticated SQL, extensions, assets table and spatial query pass |
| MinIO | http://127.0.0.1:9000 and :9001 | Health/console HTTP 200; authenticated S3 listBuckets passes |
| MQTT | mqtt://127.0.0.1:1883 | Container running; synthetic publish/subscribe round trip passes |

PostgreSQL uses its own HydroGrid volume and the cached PostgreSQL 16/PostGIS 3.7
Alpine image pinned by digest. Port 5432 was occupied, so host access uses 5440;
containers use db:5432. Installed extensions are plpgsql, postgis 3.7.0 and
postgis_topology 3.7.0. vector is not installed. MinIO retains its verified cached
September 2025 image and dedicated HydroGrid object volume. GENGIS was not changed.

## Checks completed

- `docker compose up -d --build --wait --wait-timeout 120` completed successfully.
- Node images built using Node 22.24.0 and pnpm 10.11.0; API TypeScript checks and
  web TypeScript/production build passed.
- Intelligence image uses Python 3.11.18 and uv 0.11.16 with the existing lockfile.
- Five pytest cases passed inside the Linux intelligence container: health plus
  four independent upper/lower reservoir and electricity baseline balance checks.
- Both generators ran inside Docker and wrote 365 daily and 192 hourly synthetic
  records into the ignored host data/generated bind mount.
- API-container authenticated DB and MinIO connections and HTTP communication to
  intelligence passed as setup smoke checks. No application persistence feature
  was implemented by these checks.
- Host HTTP checks passed for all exposed application/storage endpoints.
- MQTT synthetic round trip passed.
- Root .env remains ignored; Docker build contexts exclude environment files,
  host dependencies, generated data and git metadata.

## Remaining work

pgvector and vector-backed RAG are deliberately deferred, not setup blockers.
Fresh-machine retrieval of the pinned cached MinIO image remains unverified.
Images are local development images, not hardened production deployments.
Starlette emits a non-failing httpx deprecation warning.

The web still shows planned phase cards. API and intelligence are scaffolds.
Phase engines, persisted scenarios, dispatch API/dashboard integration, GIS and
equipment views, forecasts, secure uploads, RAG and orchestration remain planned.
Baseline tests do not satisfy the complete P0 fault/boundary acceptance matrix.

All repository source/configuration/design files were reviewed in the initial
setup. The approved three-service and four-phase boundaries remain intact.
The deployment change and deferred vector extension are recorded in
[ADR 0004](adr/0004-compose-stack-and-deferred-pgvector.md), superseding earlier
host-runtime choices. This setup snapshot is being committed for handover.
No full feature implementation or deployment outside the local machine was performed.

See [handover](HANDOVER.md) and [known issues](KNOWN_ISSUES.md).

## Approved design milestone
Steps 02–08 design approved; specifications consolidated in docs/specifications. Application implementation and engineering validation remain pending. No runtime tests rerun in this documentation-only change.
