# HydroGrid AI

AI-powered closed-loop water–energy nexus digital twin. Synthetic-first. Monitoring, simulation and decision support only.

## Quick start
Install Node 22, pnpm 10, Python 3.11, uv and Docker Compose. Copy `.env.example` to `.env` and change credentials. Run `docker compose up -d`, `pnpm install`, then `pnpm dev`. In another terminal run `cd services/intelligence && uv run uvicorn app.main:app --reload --port 8000`. Generate demo data with `python scripts/generate_demo.py`.

Web: http://localhost:5173; API: http://localhost:3000; intelligence: http://localhost:8000/docs.

Read AGENTS.md and docs/architecture.md before development. This is a scaffold, not a validated engineering system.

## Closed-loop MVP
Four dispatch modes: water priority, grid priority, intelligent hybrid and manual. See [closed-loop design](docs/closed-loop.md). Run `python scripts/generate_dispatch_demo.py` for an illustrative hourly simulation.
