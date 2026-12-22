# Architecture
Three application services: React/Vite web (5173), Express API (3001), FastAPI intelligence (8000). Infrastructure: PostgreSQL/PostGIS, MinIO, Mosquitto. All six services run in Docker Compose for local development by user decision on 2026-12-21. PostgreSQL is exposed on host port 5440 and uses port 5432 internally. The database image adds pgvector 0.8.0 to the pinned PostGIS image and migration 0003 enables it ([ADR 0009](adr/0009-enable-pgvector-extension.md)). Migration 0004 stores the engineering knowledge index there ([ADR 0011](adr/0011-rag-in-pgvector-with-local-embeddings.md)): intelligence parses, chunks and embeds with a local model, and the API persists and searches. This changes deployment, not application ownership or phase boundaries.
API owns operational persistence and validation; Python owns ML, simulation and RAG. Use internal REST and in-process events; MQTT for simulated telemetry. Persist scenario results before publishing events. No Kafka initially.
## Phases
Each phase has collection, inspection, anomaly detection and analysis modules.
1 Watershed: rainfall, runoff, storage, surface area and permissible release.
2 Energy: hydro P=rho*g*Q*H*eta, pvlib solar, generation and released water.
3 Grid: pandapower, simulated SCADA, asset health and available pumping power.
4 Water: WNTR/EPANET, leak detection, allocation and pumped storage.
P1 -> P2/P4; P2 -> P3/P4; P3 -> P2/P4; P4 -> P1/P3. Feedback applies to next timestep, not an unbounded recursive event loop. Use explicit scenario and time identifiers. Pumping consumes more energy than recoverable generation.
## AI
Hybrid RAG in pgvector with document citations (ADR 0011); structured telemetry via validated tools; bounded LangGraph orchestration with a deterministic plan and at most one checked LLM synthesis per question (ADR 0012). LLM provider is configurable and optional (B1). Human review for all operational recommendations; no actuation path.
## Visualization
CesiumJS 2D/3D GIS; separate Three.js equipment view sharing selected asset state. Use local GeoJSON first; external terrain/imagery credentials optional.
## Uploads
Multer validation, private MinIO storage, metadata in PostgreSQL, Python parsing and embedding. CSV/JSON/GeoJSON/PDF/images first. Size limits, MIME/content validation and authorization required before enabling uploads.
## Data
HG-001 fictional reservoir. Synthetic/real/hybrid adapters share schema and provenance. Real data requires calibration and licensing review. No claims of real-world accuracy.

## Closed-loop dispatch (P0)
See [closed-loop design](closed-loop.md). Phase 2 allocation routes power to Phase 3 grid and Phase 4 pumps; Phase 4 returns water to controlled upper storage in Phase 1 at the next step. Central intelligence coordinates bounded hourly scenarios. All four modes share the same constraints. No new service or phase.

## Detailed engineering specifications
See [case study](specifications/01-case-study.md), [registry](specifications/02-asset-registry.md), [data](specifications/03-data-architecture.md), [simulation](specifications/04-simulation-engine.md), [AI](specifications/05-ai-and-scenarios.md) and [MVP](specifications/06-mvp-scope.md). These refine the existing architecture; the pgvector extension is enabled (ADR 0009) and holds the hybrid knowledge index (ADR 0011).
