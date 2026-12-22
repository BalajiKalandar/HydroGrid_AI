# HydroGrid AI

Closed-loop water–energy digital twin of **HG-001**, a fictional Maharashtra case with an upper and a
lower reservoir, 12 MW hydro, 8 MW AC floating solar, 10 MW return pumps, an 11/33 kV network and
water supply for 50,000 people. Everything is **synthetic**: simulation, monitoring and decision
support only — no real plant, no calibrated accuracy, and no actuation of anything.

What works (MVP milestones M0–M7, see [acceptance report](docs/ACCEPTANCE.md)):

- Deterministic hourly engine: both reservoir balances, hydro/solar/pump physics, four dispatch
  modes (water priority, grid priority, hybrid, manual) under shared safety limits, independent
  water and electricity validation every hour; 10 scenarios (normal, flood, drought, high solar,
  peak, turbine/pump failure, transformer overload, pipeline leak, grid outage).
- API persistence (PostgreSQL/PostGIS, versioned migrations, MQTT events after commit), mode
  comparison on identical inputs, guarded demo reset.
- Simulated sensors, rule-based anomaly and leak detection on observations only, procedural
  inspection imagery, and a deterministic (no-LLM) assistant that answers only from cited evidence.
- Seven-screen web UI with a Cesium map, single-line diagram, phase tabs (monitoring, inspection,
  anomalies, decision support), operations comparison and Central AI.

## Run it

Docker Desktop (Linux containers) is the only prerequisite. On a new checkout copy `.env.example`
to `.env` and set local credentials.

```powershell
docker compose up -d --build          # web 5173, API 3001, intelligence 8000, PostGIS 5440, MinIO 9000/9001, MQTT 1883
```

Open http://127.0.0.1:5173, then Operations → **Prepare demo**. The presenter runbook is
[docs/DEMO.md](docs/DEMO.md).

## Verify

```powershell
docker compose run --rm --no-deps intelligence python -m pytest        # engine, monitoring, AI (87)
docker compose run --rm --no-deps api pnpm test                         # API integration (15)
docker compose run --rm --no-deps -w /workspace api pnpm test:contracts # shared contracts (8)
docker compose run --rm --no-deps web pnpm test                         # UI logic (7)
docker compose -f tools/visual-check/compose.yaml run --rm --build browser   # rendered UI, screenshots
docker compose -f tools/acceptance/compose.yaml run --rm acceptance          # spec 06 acceptance
```

From Git Bash, prefix commands that pass `-w /workspace` with `MSYS_NO_PATHCONV=1`.

## Read next

[Development guide](docs/DEVELOPMENT_GUIDE.md) · [Handover](docs/HANDOVER.md) · [development status](docs/DEVELOPMENT_STATUS.md) ·
[known issues](docs/KNOWN_ISSUES.md) · [architecture](docs/architecture.md) ·
[closed-loop design](docs/closed-loop.md) · [specifications](docs/specifications/07-implementation-plan.md) ·
ADRs in [docs/adr](docs/adr). Contributors (human or agent) start with [AGENTS.md](AGENTS.md).
