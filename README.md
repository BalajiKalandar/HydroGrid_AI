# HydroGrid AI

AI-powered closed-loop water-energy nexus digital twin. Synthetic-first.
Monitoring, simulation and decision support only. This is a scaffold, not a
validated engineering system.

## Docker quick start

Docker Desktop with Linux containers and Docker Compose are the runtime
prerequisites. Copy .env.example to .env on a new checkout and set unique local
credentials, keeping DATABASE_URL consistent. An ignored .env already exists on
the current development machine.

```powershell
docker compose up -d --build
docker compose ps
```

All three applications and all three infrastructure services run in Docker:
web (5173), API (3001), intelligence (8000), PostgreSQL/PostGIS (5440),
MinIO (9000/9001) and MQTT (1883). PostgreSQL's internal port remains 5432.
pgvector is intentionally deferred by user decision.

- Client: http://127.0.0.1:5173
- API health: http://127.0.0.1:3001/health
- Intelligence docs: http://127.0.0.1:8000/docs
- MinIO console: http://127.0.0.1:9001

```powershell
docker compose exec intelligence python -m pytest
docker compose exec intelligence python /workspace/scripts/generate_demo.py
docker compose exec intelligence python /workspace/scripts/generate_dispatch_demo.py
```

Generated files appear in ignored data/generated. The Node image build runs
TypeScript checks and the web production build. Containers serve a development
scaffold, not a hardened production deployment.

Read AGENTS.md, [architecture](docs/architecture.md),
[closed-loop design](docs/closed-loop.md), [handover](docs/HANDOVER.md),
[development status](docs/DEVELOPMENT_STATUS.md) and
[known issues](docs/KNOWN_ISSUES.md) before feature development.

## Approved engineering design
See [implementation plan](docs/specifications/07-implementation-plan.md) and [MVP scope](docs/specifications/06-mvp-scope.md); the numbered specifications cover the case, registry, data, simulation and AI. Design approval is not implementation completion.
