# ADR 0014: Optional HydroFlow CFD worker (compose profile)

Date: 2026-12-23. Status: accepted (HydroFlow Intelligence brief C0–C10, authorised by the owner; compute budget approved the same day).

This is a **scoped exception** to [ADR 0001](0001-preserve-v2-service-boundaries.md) and to the "three application services" rule in AGENTS.md. Those still hold for the application itself.

## Context

HydroFlow must run actual CFD (OpenFOAM) for the Phase 2 runner. OpenFOAM is a large native toolchain: about 250 MB compressed, MPI, its own environment. It runs jobs that take minutes to hours and need a fixed CPU and memory budget. The owner's brief asks for this as an **optional worker behind a compose profile**, and the application must start and work without it. Two alternatives were rejected:
- **Inside `intelligence`:** this would add the toolchain to every deployment and let long CPU-bound jobs compete with request handling and the engine.
- **Inside `api`:** this would mix the Node API with a native solver and its process management.

## Decision

- **Separate optional service.** `services/hydroflow` is built on the pinned `opencfd/openfoam-run:2506` image (GPL-3.0, used unmodified as a separate program). It is declared in `docker-compose.yml` under `profiles: ["hydroflow"]`. It is never started by default, and no service depends on it.
- **Compute-only, no data authority.** It has no database access, no credentials and no MinIO access. It writes only to its own `hydroflow` volume.
- **Single integration point.** The API is the only client (`HYDROFLOW_URL`). It owns persistence (migration 0011, MinIO bucket `hydrogrid-hydroflow`), authorisation and the human-decision record. When the worker is unreachable, the API answers `503 hydroflow_unavailable` for compute routes and serves the in-repo reference pack (`data/hydroflow-reference`) for reads.
- **Fixed budget.** 4 CPUs and 6 GB (`cpus`, `mem_limit`), one CFD job at a time, as approved by the owner.
- **No new runtime dependency elsewhere.** Web, API and intelligence images gain no OpenFOAM or ML dependencies. The surrogate runs inside the worker. Central AI reads persisted HydroFlow records through the API only.

## Consequences

- **Default stack unchanged.** The default `docker compose up` stack is the same three application services plus infrastructure.
- **Dev workflow.** Developers start the worker explicitly (see HYDROFLOW_GUIDE). In dev, its source is bind-mounted read-only, and Python changes need a container restart, which kills any running case. The case is then marked `failed`, never accepted.
- **Scope limit.** Any further optional compute worker needs its own ADR. This exception does not generalise to per-phase microservices.
