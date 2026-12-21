# 72-hour roadmap
Day 1: install and smoke-test scaffold; generate synthetic reservoir and GIS assets; implement watershed water balance and forecasting baseline.
Day 2: hydro/solar calculations, grid load flow and equipment twin, hydraulic network and leak detection; connect phase outputs.
Day 3: RAG with citations, tool calling and LangGraph scenario workflow; integration tests and demo.
P0: one measurable end-to-end use case per phase. P1: uploads, telemetry, equipment viewer and scenario orchestration. P2: richer inspection models. Future: real data, calibrated CFD, robotics, AR, industrial read-only integration.

## Jury enhancement (P0, supersedes conflicting priorities above)
Day 1: upper/lower reservoir and hourly synthetic demand/solar profiles, shared dispatch contracts, conservation tests. Day 2: integrate four modes and phase feedback; dashboard allocation and scenario comparison. Day 3: explain decisions with AI, animate flows if time permits, validate demo. Prioritize closed-loop integration over advanced inspection or CFD. Rule-based hybrid first; constrained predictive optimization later.

## Approved hackathon execution order
The [MVP scope](docs/specifications/06-mvp-scope.md) and [milestones M0–M7](docs/specifications/07-implementation-plan.md) govern delivery and supersede conflicting earlier feature priorities. Preserve full design capacities; defer full dataset and advanced AI work.
