# Backend and intelligence progress

Branch: `feature/backend-intelligence`. Scope: API, intelligence, contracts, synthetic data and migrations.
No frontend source edits. Shared B1 dependency/configuration changes were explicitly approved by the user.
Existing M0–M7 acceptance remains intact; the original acceptance report is historical, not rerun here.

## B1 — optional LLM integration (2026-12-22)

Implemented server-side Anthropic (user selection), OpenAI and OpenAI-compatible adapters. Disabled by
default, configurable model ID, no credentials in API payloads. The existing assistant route uses LangChain
tools and a three-node LangGraph: plan, retrieve, explain. All 12 evidence tools have strict argument
schemas. Limits: two model calls, four selected tool calls, one model-selected non-persisted setpoint evaluation,
1,800 output tokens per call, 90,000 serialized evidence characters. Provider timeout is 15 seconds
(configurable 1–30), no retries. Evidence HTTP timeouts remain separate; no global deadline is claimed.

LLM output adds a summary and cited hypothesis. Deterministic findings, causes, constraints, confidence
and approval-gated actions remain authoritative. No persistence or actuation tool is exposed. Unknown
tools, invalid arguments/citations, excessive calls, missing dependencies/credentials and provider
errors return the deterministic assessment with a fallback limitation. Provider exception text is
never returned/logged. Successful LLM assessments use unique IDs to preserve history.

The assistant is retrospective across a completed run; selecting a step is not an as-of cutoff.
Citations establish evidence identity, not factual truth. LLM explanations remain unverified.
No new service, pgvector, migration, executable LLM action or engineering solver change.

### Tests

Isolated project `hydrogrid-backend-b1`: API 33001, intelligence 38000, PostGIS 35440,
MinIO 39000/39001, MQTT 31883; separate project volumes including generated data.

- Final locked-image Python suite: **102 passed** (original 87 plus 15 B1 cases), two existing Rasterio warnings.
- API integration **15 passed** on isolated PostGIS/MinIO/MQTT/intelligence; contracts **8 passed**.
- API TypeScript and existing web production builds passed; no frontend source changed.
- Anthropic adapter protocol test passed using actual ChatAnthropic tool binding and structured
  response parsing with a scripted SDK response (no network inference).
- No-AI-dependency image: **10 assistant/health tests passed**. Existing web logic: **7 passed**.
- Shared locked-image Docker build/start passed. End-to-end no-LLM API request: two findings,
  six evidence references, assessment persisted and retrieved through the API.
- Live Anthropic inference: verified 2026-12-22 with `claude-sonnet-5-5` (see below).

### Live verification (2026-12-22)

The first live request fell back to the deterministic answer. Planning (tool selection) worked; the
explanation step failed because LangChain's default `with_structured_output` method forces a tool call,
which current Claude models (Sonnet 5.5, Opus 5.5, Fable 5.1/5.2) reject; the model answered without the
tool and LangChain raised `OutputParserException`. Fix: `method='json_schema'` (native structured output,
`output_config.format`; already LangChain's OpenAI default). The adapter protocol test now asserts no
`tool_choice` and a `json_schema` output format on the explanation request, with a text JSON reply.

Built from the committed B1 tree only (uncommitted B2 forecast work excluded), isolated project
`hydrogrid-backend-b1`, key only in the intelligence container:

- Two live questions on the persisted SCN-009 leak run (leak impact at step 20; storage/balance/spill at
  step 10): `llm_used: true`, `generated_by: langgraph_evidence_v1`, 10.8–16.1 s end to end, three findings
  each (LLM finding `hypothesis`), every citation resolved to retrieved evidence, no fallback limitation.
  Both assessments persisted and listed. The model kept detector inferences separate from observations and
  stated that the leak's energy share is not quantifiable from the evidence rather than inventing one.
- No key text in responses or in API/intelligence container logs.
- Sequential reruns after the live requests: Python **102 passed**, API integration **15 passed**,
  contracts **8 passed**, workspace build passed.
- Not measured: answer quality across a question set, latency distribution, or cost per request. Two live
  requests are a protocol check, not an evaluation. Provider errors remain unlogged by design, so diagnosing
  future fallbacks needs an out-of-band reproduction like the one used here.

Do not run live smoke requests concurrently with API integration tests on the same test broker:
the existing MQTT subscriber consumes every run topic while recreating its throwaway database.
One concurrent smoke run caused two integration failures; the sequential rerun is the final result.
The development/frontend brokers and databases were never used for these tests.

### Dependencies and approved shared integration

The user approved shared B1 changes on 2026-12-22. The intelligence AI extra now pins LangChain 1.7.1,
LangGraph 1.3.5, langchain-anthropic 1.9.2 and langchain-openai 1.8.11. `uv.lock` was regenerated with
uv 0.11.16/Python 3.11; unused langchain-postgres/pypdf extras and their unused dependencies were removed
(pgvector remains deferred). Docker installs the locked AI extra. The temporary test requirements file
and runtime installation command were removed; isolated testing now uses the shared build unchanged.

Integration files changed with approval:

1. `services/intelligence/pyproject.toml` and `uv.lock`.
2. `infrastructure/docker/intelligence.Dockerfile`: `uv sync --locked --extra ai`.
3. `docker-compose.yml` and `.env.example`: optional provider/model/timeout and server-side keys,
   only injected into intelligence. `LLM_API_KEY` is retained as a documented unused legacy variable.

No pnpm change is needed. User delegated model selection: default `claude-sonnet-5-5`, chosen for
bounded tool use and explanation based on [Anthropic's Sonnet documentation](https://platform.claude.com/docs/en/models/sonnet-5-5/overview).
This is a provisional suitability choice, not a popularity or HydroGrid accuracy claim. Other providers
must set their own model ID explicitly. For a live test, set `ANTHROPIC_API_KEY`, `HG_LLM_MODEL` and
`HG_LLM_PROVIDER=anthropic` in ignored `.env.backend-test`. Never commit or display its contents.

```powershell
docker compose --env-file .env.backend-test -p hydrogrid-backend-b1 -f docker-compose.yml -f services/intelligence/testing/backend.override.yaml up -d --build --wait api
docker exec hydrogrid-backend-b1-intelligence-1 python -m pytest -q
docker exec hydrogrid-backend-b1-api-1 pnpm test
docker exec -w /workspace hydrogrid-backend-b1-api-1 pnpm test:contracts
docker exec -w /workspace hydrogrid-backend-b1-api-1 pnpm build
```

Frontend handoff: [BACKEND_API.md](BACKEND_API.md). References:
[LangChain Anthropic](https://docs.langchain.com/oss/python/integrations/chat/anthropic),
[LangChain OpenAI](https://docs.langchain.com/oss/python/integrations/chat/openai),
[LangGraph StateGraph](https://reference.langchain.com/python/langgraph/graph/state/StateGraph).

## B2 — causal 24-hour forecasts and advisory dispatch ranking (2026-12-22)

Started by Codex (implementation), finished here (tests, fixes, docs). No new service, dependency,
migration or persistence; forecasts are computed on request and never stored, published or actuated.

- Intelligence `POST /forecasts` (`app/forecasting.py`, `app/forecast_contracts.py`): input is exactly
  24 contiguous hourly history rows ending at `as_of_step` (23–71) through an allowlisted projection;
  no events, summaries, fault plans or future steps. Rollout reuses the constrained hourly engine
  (`step`), so every candidate is validated for both reservoirs, transit, supply ledger and electricity.
- Assumptions (all in `limitations`): weather repeats the preceding day; inflow persists the last 6 h
  mean; demand uses design shapes scaled to historical daily means; wind provisionally 2 m/s; outages
  known at the cutoff (pump/turbine faults, grid outage, distribution transformers) persist for 24 h;
  no future faults, recoveries, rainfall changes or leaks are predicted. No accuracy claim, no intervals.
- Candidates: water_priority, grid_priority, hybrid (+ manual when requested). Recommendation is the
  lowest lexicographic key: essential water shortfall, essential electricity unserved, total water
  shortfall, total unserved, spill, objective penalty (`balanced` | `water_security` | `grid_exchange`).
  Fixed modes only, not an optimal hourly schedule. `requires_human_approval: true`, `executable: false`.
- API `POST /api/runs/:runId/forecast` reads only steps `as_of_step-23..as_of_step` in SQL and projects
  them before calling intelligence. Cutoff beyond the run returns 422 `insufficient_history`.
- Assistant `get_forecast` returns compact evidence (no engineering trace) as a cited `hypothesis`;
  fewer than 24 h of history reports unavailable.

### Fixes made while testing

- LLM tool default: Claude called `get_forecast` without a step and the tool silently used the run's last
  step, so a live answer about step 30 described the step-47 forecast. The orchestrator now defaults the
  step to the selected step (test added). System prompt now distinguishes the causal forecast from
  retrospective run evidence (it previously said "not an as-of forecast", which the model repeated).
- API: a cutoff beyond the run previously surfaced as a generic 400 schema error; now a clear 422.

### Tests

- `tests/test_forecast.py` (20): future erasure — a pump trip injected at hour 30 changes the realized run
  but leaves histories to hour 23, and therefore the forecast, byte-identical, and the unknown fault does
  not appear; AST guard that the module never references realized forcing or the scenario catalog;
  allowlist projection; rejection of short, gapped, shifted or manual-without-fraction history; timeline,
  storage continuity, bounds, no simultaneous import/export, import limit, residuals; advisory ranking;
  determinism; manual candidate; persisted pump/transformer faults; grid outage (no exchange); full and
  minimum upper storage; out-of-range storage rejected; route 200/422; assistant tool.
- Minimum storage note: at minimum upper storage, turbines and spill stop but evaporation can still lower
  storage slightly below `min_storage_m3`. This matches the engine's existing validation rule (controlled
  releases preserve minimum storage; natural losses may not) and is tested as such, not loosened.
- API integration (+1): forecast equals one built from steps 0–23 although 24–47 are persisted; no run,
  step or MQTT event is created; 422 beyond run, 400 before 24 h or manual without fraction, 404 unknown.
- Contracts (+2): request bounds/strictness and 24-row contiguous history ending at the cutoff.
- Final isolated Docker run: Python **123 passed**, API integration **16 passed**, contracts **10 passed**,
  workspace build passed. Live: forecast endpoint 58 ms (≈120 kB, includes the 24-step engineering trace);
  one live assistant question at step 30 cited the step-30 forecast, labelled it a causal synthetic
  baseline, and kept forecast values separate from observations. No key text in logs or responses.

### Not done / open

- No forecast skill evaluation against later simulated steps (would only measure agreement with the same
  synthetic engine, not real accuracy); no prediction intervals; persistence assumptions are crude.
- No frontend UI for forecasts yet (handoff in BACKEND_API.md). Responses include full engineering steps;
  a compact mode may be wanted for the web client.

## B3a — opt-in AC load-flow verification (2026-12-22)

Scope: electrical side of B3. The hydraulic (WNTR) solver is not started.

### Implementation

- `RunRequest.ac_load_flow` (strict boolean, default `false`). Default runs are unchanged: no `ac` field,
  same solvers, limitations and ledger. The flag is part of the request, so an AC run has its own run ID.
- `app/phases/grid/acflow.py`: pandapower 3.5.6 Newton–Raphson (flat start, 1e-9 MVA tolerance, at most
  30 iterations) on a representative network built from the accepted registry topology: GRD001 (ideal
  slack, 1.0 pu) – 33 kV line – BUS002 – TRF001 30 MVA – BUS001 11 kV (hydro, floating PV, return pumps,
  station auxiliaries, water infrastructure); BUS002 – two 33 kV lines – TRF002/TRF003 10 MVA – two 11 kV
  consumer buses with a normally open tie.
- What it does: solves the AC network for the setpoints the simplified balance already committed and
  reports per step: bus voltages, line and transformer loading, AC losses, active and reactive exchange at
  GRD001, violations, 80% loading warnings, and the difference from the simplified losses and exchange. The
  run summary gains `electrical_ac`; `solvers.electrical_ac_verification` names the solver and network.
- What it does not do: it never changes the dispatch. Import/export, losses, curtailment and shedding in
  the ledger remain the labelled simplified balance. Breaches are reported, not corrected; there is no AC
  re-dispatch loop and no optimal power flow.
- Failure handling: non-convergence raises `SimulationValidationError` (`reason: ac_load_flow_not_converged`)
  and the run is rejected; there is no fallback to the simplified result. An active or reactive power
  residual above 1 W / 1 var, recomputed from element results, also rejects the run. If pandapower is
  missing, an AC request fails with an explicit error.
- Grid outage: no islanding is modelled, so outage steps are reported `de_energised_grid_outage` (no load
  flow) and any energised setpoint in those steps is an error. One distribution transformer out closes the
  tie (matching the pooled-capacity rule of the simplified model); both out leaves consumer buses
  de-energised.
- Dependency: new pinned extra `power = ["pandapower==3.5.6"]`, installed in the intelligence image
  (`uv sync --extra ai --extra power`). The lockfile already resolved 3.5.6 via `engineering`; no new
  packages were resolved.

### Provisional parameters (medium-level decision, documented, not approved)

`data/synthetic/config/electrical_network.json` (`status: provisional_screening_parameters_not_approved`,
added to the input manifest):
- Line lengths: straight-line distances between registry coordinates (3.06, 1.08, 1.42 km).
- 33 kV overhead lines: 0.12–0.16 Ω/km, 0.36–0.38 Ω/km, 10 nF/km; 600 A tie to the grid, 300 A feeders.
- Transformers: TRF001 vk 10% / vkr 0.4% / 25 kW iron loss; TRF002/TRF003 vk 8% / vkr 0.6% / 12 kW.
- Generators at unity power factor (no voltage control); loads at 0.95 (consumers and return pumps) or 0.9
  (auxiliaries, water infrastructure); consumer categories split 50/50 across the two distribution buses.
None of these are surveyed or rated values. Consumer power factor matches `power_factor_target` (0.95)
so the AC model and the simplified capacity rule use the same assumption.

### Findings on the provisional network (synthetic, not accuracy claims)

- All 10 scenarios × 3 fixed modes (48 h, June) converge; maximum active residual ≈ 0.0002 W.
- Nominal operation: voltages 0.972–1.001 pu, branch loading ≤ 58%, no violations.
- The 2% loss surrogate overstates losses on this network about 2.4× (SCN-001 hybrid 48 h: 4.79 MWh AC
  vs 11.48 MWh simplified; GRD001 exchange differs by up to 0.21 MW).
- SCN-008 (TRF003 out): the simplified rule loads TRF002 to exactly its active-power capacity, but AC
  loading reaches 104–105% in 3–4 hours (transformer reactive draw and voltage drop). Reported as
  `transformer_overload`; dispatch unchanged. This is the main gap the simplified model hides.
- SCN-010 grid outage: 4 de-energised steps, no islanding.
- Run time in Docker: about 85 ms per step (48 h ≈ 4 s), plus pandapower import on first use.

### Tests

- `tests/test_acflow.py` (15): default runs unchanged; the AC run's ledger equals the simplified run step by
  step; exchange re-derived from engine fields (served load + AC losses − generation); limits and
  summary on the nominal case; determinism; SCN-008 tie closure and reported overload without re-dispatch;
  SCN-010 de-energised steps; turbine/pump trips in all fixed modes; non-convergence rejects the run;
  overvoltage, undervoltage, line overload, loading warning, import and export limit detection;
  inconsistent setpoints rejected; config validation; missing pandapower fails loudly; strict route flag.
  Skipped when pandapower is absent (host); always run in the Docker image.
- API integration (+1): an AC run persists `ac` per step, `electrical_ac` in the summary and both solver
  labels; import/export match the non-AC run; a non-boolean flag returns 400.
- Contracts (+1): strict boolean flag; strictly typed `electrical_ac` summary.
- Final isolated Docker run: Python **138 passed**, API integration **17 passed**, contracts **11 passed**,
  workspace build passed.

### Not done / open

- Hydraulic network solver (WNTR/EPANET): not started.
- No AC re-dispatch: a violation does not curtail, shed or re-run the step.
- Forecasts and comparisons do not request the AC check; no frontend display yet.
- Network parameters need engineering review before any result is treated as more than illustrative.

## Next milestones

- B1: complete; live Anthropic inference verified 2026-12-22 (`claude-sonnet-5-5`).
- B2: complete 2026-12-22 (fixed-mode advisory ranking; no optimal hourly schedule).
- B3a: AC load-flow verification complete 2026-12-22 (opt-in, reports breaches, no re-dispatch).
- B3b: opt-in WNTR hydraulic solver with independent convergence and mass-balance checks.
