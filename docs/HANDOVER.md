# Local Docker development handover

Updated 2026-12-21. User requested every service in Docker and explicitly deferred
pgvector. This supersedes earlier instructions to start host Node/Python processes.

## Start and stop

Docker Desktop with Linux containers and Compose is required. Host Node, Python,
pnpm and uv are not required to run the Docker stack. Keep the existing ignored
root .env. On a new checkout copy .env.example and set unique DB/MinIO credentials.
Do not publish .env or put secrets in VITE_ variables.

```powershell
docker compose up -d --build
docker compose ps
docker compose logs --tail 100 web api intelligence db minio mqtt
docker compose stop
```

Rebuild after source changes; source code is copied into development images, not
bind-mounted. Compose runs exactly three app services and three infrastructure
services. Stop/start preserves database and object-store volumes. Do not use
`docker compose down -v` unless intentionally deleting that data.

## Endpoints and credentials

| Service | Host endpoint | Internal endpoint |
| --- | --- | --- |
| Web | http://127.0.0.1:5173 | web:5173 |
| API | http://127.0.0.1:3001/health, /api/ready, /api/runs | api:3001 |
| Intelligence | http://127.0.0.1:8000/health, /docs | intelligence:8000 |
| PostgreSQL/PostGIS | localhost:5440 | db:5432 |
| MinIO S3 | http://127.0.0.1:9000 | minio:9000 |
| MinIO console | http://127.0.0.1:9001 | minio:9001 |
| MQTT | mqtt://127.0.0.1:1883 | mqtt:1883 |

DB name/user default to hydrogrid; password is POSTGRES_PASSWORD in root .env.
MinIO login uses MINIO_ROOT_USER and MINIO_ROOT_PASSWORD from that file. Compose
injects internal service addresses into the API; the host DATABASE_URL uses 5440.
Since M3 the API persists the registry, runs and comparisons (see below).

## Verify and generate synthetic data

```powershell
docker compose exec intelligence python -m pytest
docker compose exec intelligence python /workspace/scripts/generate_demo.py
docker compose exec intelligence python /workspace/scripts/generate_dispatch_demo.py
docker compose exec db psql -U hydrogrid -d hydrogrid -c '\dx'
# M1 geography/registry/forcing (writes data/generated/HG001-<hash>/ and current.json)
docker compose run --rm --no-deps intelligence python -m app.generate
# TypeScript contract tests
docker compose run --rm --no-deps -w /workspace api pnpm test:contracts
# M2 engine (intelligence service; results are not persisted until M3)
curl http://127.0.0.1:8000/simulation/scenarios
curl -X POST "http://127.0.0.1:8000/simulation/runs?include_metrics=true" -H "Content-Type: application/json" \
  -d '{"schema_version":"1.0.0","scenario_id":"SCN-004","dispatch_mode":"water_priority","duration_hours":48,"start_utc":"2025-04-17T00:00:00Z"}'
```

M3 API (persists runs; migrations run automatically at API startup):

```powershell
curl http://127.0.0.1:3001/api/ready
curl -X POST http://127.0.0.1:3001/api/comparisons -H "Content-Type: application/json" `
  -d '{"schema_version":"1.0.0","scenario_id":"SCN-004","start_utc":"2025-04-17T00:00:00Z","duration_hours":48,"modes":["water_priority","grid_priority"]}'
docker compose run --rm --no-deps api pnpm test      # integration tests (throwaway DB hydrogrid_m3_test)
docker compose run --rm --no-deps api pnpm migrate   # apply migrations manually
```

Schema changes need a new numbered file in apps/api/migrations; never edit an
applied one (the API refuses to start on checksum drift). Rebuild the api image
after source changes.

M4 web UI: open http://127.0.0.1:5173. Use **New run** (top right) or Operations →
**Run comparison**; the timeline at the bottom steps through hours on every screen.
The first page load pre-bundles Cesium and can take ~20 s.
Before a demo: Operations → **Prepare demo** (or `POST /api/demo/seed`). To start
clean: Operations → **Reset demo…**, type `RESET HG-001 DEMO` (deletes all
persisted runs/comparisons, keeps the registry, then re-prepares the demo set).
Reset is enabled only because docker-compose.yml sets ALLOW_DEMO_RESET=true.
M6: phase screens have working Anomalies and Inspection tabs; Central AI answers questions
from evidence (no LLM). Load inspection images once with `POST /api/inspection/sync` (or the
button in any Inspection tab); demo reset keeps them. Assistant: `POST /api/assistant` with
`{"question":"Are we losing water anywhere?","simulation_run_id":"<id>","step_index":20}`.
The intelligence service reads evidence from the API via API_URL (set in docker-compose.yml).
M7: acceptance runner and clean-start procedure in [ACCEPTANCE.md](ACCEPTANCE.md); jury
runbook in [DEMO.md](DEMO.md). Both tools/ projects are standalone and never modify the app stack;
the acceptance runner only resets data when `ALLOW_RESET=true` (use it on the clean-start stack).
Visual smoke check (separate Compose project, see tools/visual-check/README.md):
`docker compose -f tools/visual-check/compose.yaml run --rm --build browser`. Rebuild the web image
after source changes (`docker compose up -d --build web`); UI logic tests:
`docker compose run --rm --no-deps web pnpm test`.

As of M2 the Python suite has 50 tests (19 at M1). Runs are 1–72 h inside 2025,
hour-aligned UTC; failed physical validation returns HTTP 500 `invalid`, bad
requests 422. Rebuild the intelligence image after
changing data/synthetic, app or tests (they are copied, not mounted). From Git
Bash, prefix commands that pass `-w /workspace` with `MSYS_NO_PATHCONV=1`.

Before M0 the suite had five cases (health plus four baseline conservation
checks); see the M1 count above. Legacy generation writes 365 daily and 192 hourly synthetic rows into the host
data/generated bind mount. No real measurements or calibrated accuracy are claimed.
PostGIS and vector (pgvector 0.8.0, migration 0003, ADR 0009) should both be installed. Adjust psql user/database if
changed in .env. Database initialization runs only on a fresh volume; later schema
changes require migrations.

Application images use Node 22/pnpm 10.11.0 and Python 3.11/uv 0.11.16 with locked
dependencies. Engineering/AI extras are not installed. The MinIO digest is cached
on this machine; another machine must obtain that exact image from a trusted
source or use an approved MINIO_IMAGE override.

The previous host processes were stopped by verified identity during migration.
data/generated/local-processes.json and earlier host logs are historical and must
not be used to stop current processes. Use Compose commands to manage this stack.

## Remaining work

The pgvector extension is enabled (ADR 0009); vector-backed RAG is not implemented yet. Next development, after review, is a
small deterministic end-to-end dispatch path with independent water/electricity
balances and boundary/fault tests. Phase 2 owns allocation; Phase 4 owns pumping;
Phase 1 receives returns next timestep; Phase 3 supplies demand/export limits.
Manual mode cannot bypass constraints. Full feature implementation has not begun.

See [status](DEVELOPMENT_STATUS.md), [known issues](KNOWN_ISSUES.md) and
[deployment decision](adr/0004-compose-stack-and-deferred-pgvector.md).

## Engineering implementation handover
After reviewing this Docker setup, follow [M0–M7](specifications/07-implementation-plan.md) and [MVP acceptance](specifications/06-mvp-scope.md). Existing commands and service boundaries remain unchanged.
