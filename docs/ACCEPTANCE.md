# MVP acceptance report (spec 06)

Checked 2026-12-22 by the automated runner `tools/acceptance` on two stacks:

1. **Clean start** — the real `docker-compose.yml` under a separate project (`hydrogrid-fresh`)
   with empty volumes and shifted ports, built and started from nothing in 41 s, then removed.
   Reset allowed. **13 of 13 checks passed**, including the rendered UI (headless visual check:
   12 screenshots, 0 console/network/Cesium errors).
2. **Development stack** — the existing database (user runs present). Reset not allowed.
   **12 passed; A11 reported as `verified_by_test`** (reset would delete user runs; it passed on
   the clean-start stack and in API integration test 12).

The same request produced the same run ID on both stacks (e.g. SCN-009 `892df58f…`): results are
reproducible across databases.

| # | Criterion (spec 06) | Clean start | Evidence (measured) |
|---|---|---|---|
| A1 | Docker starts | pass | API ready (database, schema v2, 84 registry assets, intelligence reachable); web HTTP 200 |
| A2 | Geography/assets load | pass | 84 assets inside the fictional case area, 124 typed connections, 16 inspection images in MinIO |
| A3 | Integrated 48 h completes | pass | SCN-001, SCN-004, SCN-009 (mandatory): 48 steps each, engine validation passed, ~0.4–0.5 s per request incl. persistence |
| A4 | Water/electrical balances pass | pass | max residual water ≤ 1.6e-8 m³, electricity ≤ 2.9e-9 W; independent whole-run water re-check ≤ 6.7e-8 m³; storage and transit continuity; no simultaneous import/export |
| A5 | Four modes constrained | pass | all four modes on SCN-004 within 15 MW import / 25 MW export, pump caps, 6 MW turbine rating; no hydro-to-pump cycling; a 100 % manual pump request was reduced by the controller |
| A6 | Dashboards consume the same run | pass | steps, state, anomalies, observations, metrics and comparisons serve the same run; visual check 12 screenshots, 0 issues |
| A7 | Comparison works | pass | identical inputs verified; water priority pumped 550,173 m³ with 95.9 MWh (≈63.8 MWh recoverable); grid priority +252.8 MWh net export |
| A8 | AI references evidence | pass | every finding cites evidence retrieved in the same assessment (system state, anomalies, sensor history, dependency trace); actions advisory; stored |
| A9 | Leak detection/impact | pass | leak alarm on HG001-P4-MZN001 1 h after onset, precision/recall 100 %, 0 false alarms, rate within 0.4 % of ground truth; impact +2,728 m³ raw withdrawal and +283 kWh distribution pumping, deliveries maintained |
| A10 | No-LLM simulation works | pass | all runs, detection and the assistant ran with `llm_used=false`; no model credential needed |
| A11 | Reset/repeat demo | pass | reset deleted 12 runs and re-prepared the demo; repeating the seed returned identical comparison IDs; registry and imagery kept |
| S1 | Stretch: transformer overload (SCN-008) | pass | overload alarm on HG001-P3-TRF002; 0.84 MWh flexible load shed, residential protected |
| S2 | Stretch: drought (SCN-003) | pass | no hydro release below 20 MCM even in grid priority; 65,753 m³ irrigation shortfall while municipal and environmental flow were fully served |

Automated suites at the same commit: Python 87, API integration 15, contracts 8, web 7 — all passing.

## What acceptance does not show

Passing these gates means the MVP behaves as specified on synthetic data. It does not mean:
calibrated or real-world accuracy (fictional case, provisional parameters); an AC load flow or
EPANET pressure solution (labelled simplified fallbacks); trained detectors or vision models
(rule-based; inspection thresholds set on the same 16 images); an LLM assistant (deterministic,
provider undecided); a 24 h forecast; or production readiness (no authentication, development
images). See [known issues](KNOWN_ISSUES.md).

## Reproduce

```powershell
docker compose up -d --build
docker compose -f tools/visual-check/compose.yaml run --rm --build browser
docker compose -f tools/acceptance/compose.yaml run --rm acceptance          # non-destructive
# clean start, including reset (never touches the development volumes):
docker compose -p hydrogrid-fresh -f docker-compose.yml -f tools/acceptance/fresh.override.yaml up -d --build --wait
curl -X POST http://127.0.0.1:13001/api/inspection/sync
docker compose -f tools/visual-check/compose.yaml run --rm -e WEB_PORT=15173 -e API_PORT=13001 browser
docker compose -f tools/acceptance/compose.yaml run --rm -e WEB_PORT=15173 -e API_PORT=13001 -e ALLOW_RESET=true acceptance
docker compose -p hydrogrid-fresh -f docker-compose.yml -f tools/acceptance/fresh.override.yaml down -v --rmi local
```

Reports are written to `tools/acceptance/output/` (git-ignored).
