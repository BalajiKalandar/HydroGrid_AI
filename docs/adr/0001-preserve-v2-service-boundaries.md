# ADR 0001: Preserve approved V2 boundaries

Date: 2026-12-21. Status: accepted; records existing decisions.

Deployment note: ADR 0004 supersedes the host-runtime choice below. The same
three application services now run in Compose; ownership boundaries are retained.

## Context and decision

The setup pass follows AGENTS.md, architecture.md, closed-loop.md and the P0
override in ROADMAP.md. Keep exactly three host application services: React/Vite
web, Express API and FastAPI intelligence. Compose owns PostgreSQL with PostGIS
and pgvector, MinIO and Mosquitto. Infrastructure is not an additional application
service. No Spring Boot, per-phase services or Kafka.

API owns persistence and validation; intelligence owns simulation, ML and RAG.
Persist scenario results before publishing events. Use internal REST and bounded
in-process events; MQTT is for synthetic telemetry. CesiumJS owns GIS and Three.js
owns equipment views, with shared selected-asset state.

## Consequences

Keep shared TypeScript contracts, stable asset/scenario IDs, SI quantities,
explicit units and provenance, and UTC timestamps. HG-001 remains fictional.
Dependencies and placeholder directories do not constitute implemented features.
Setup does not enable uploads, orchestration, real data or real actuation.

References: [architecture](../architecture.md), [closed loop](../closed-loop.md).
