# Backend API handoff

## B1 assistant — backward-compatible

Public: `POST /api/assistant`. Internal: `POST /assistant/assess`. Existing schema `1.0.0`.
No new required fields or endpoints. API still persists assessments and lists them through
`GET /api/runs/:runId/assessments`.

Example request (replace the illustrative UUID with a persisted run):

```json
{
  "question": "Explain the leak and its water-energy impact",
  "simulation_run_id": "892df58f-0000-4000-8000-000000000000",
  "step_index": 20
}
```

Response retains `v1.AiAssessment`. Example metadata fragment, not a full response:

```json
{
  "schema_version": "1.0.0",
  "generated_by": "langgraph_evidence_v1",
  "llm_used": true,
  "provenance": "ai_derived"
}
```

Render existing summary/findings/evidence/limitations. The LLM finding is always `hypothesis`;
its citation IDs are checked against retrieved evidence. Deterministic findings, constraints,
causes, confidence and approval-gated actions remain engineering-owned. Do not auto-execute actions.
Successful LLM results have distinct UUIDs: do not assume one assessment per question.

Fallback retains `generated_by: deterministic_rules_v1`, `llm_used: false`, `provenance: calculated`.
Provider errors add the limitation: "LLM unavailable or output rejected; deterministic evidence
assessment returned." Disabled-provider responses retain original behavior. Evidence-source HTTP
errors retain existing handling. No frontend provider or credential controls are needed.

The selected step is a view into a completed run; the assistant may cite run-wide history.
The assistant's `get_forecast` evidence is the causal forecast at the selected step; other evidence is run-wide. LLM summaries are unverified interpretations even with valid citations.

## B2 forecast — new endpoint, additive

`POST /api/runs/:runId/forecast` with body `{ "as_of_step": 23..71, "objective"?: "balanced" |
"water_security" | "grid_exchange", "dispatch_mode"?: mode, "manual_pump_fraction"?: 0..1 }`.
Response: `v1.ForecastResult` — `points` (24 hourly values for charts), `candidates` (per fixed mode:
feasibility, end storage, net export, pump energy, shortfalls, spill, residuals), `recommendation`
(`requires_human_approval: true`, `executable: false`), `limitations`, and `steps` (full engineering
trace, ~120 kB). Errors: 400 invalid body (including `as_of_step < 23`), 404 unknown run, 422
`insufficient_history` when the cutoff is beyond the run. Nothing is persisted or published.

Show it as a synthetic baseline issued at `issued_at_utc`, never as realized data; always display the
limitations and that the recommendation needs human approval. Do not offer an "apply" action.

## B3a AC load-flow verification — optional request flag, additive

`POST /api/runs` accepts `"ac_load_flow": true` (strict boolean; omitted or `false` keeps today's output
exactly). With it, each step record gains `ac` (`status` `solved` | `de_energised_grid_outage`,
`bus_voltage_pu`, `line_loading_fraction`, `transformer_loading_fraction`, `pcc_active_w` (positive =
import), `pcc_reactive_var`, `losses_w`, `violations[]`, `warnings[]`, `delta_vs_simplified`), the summary
gains `electrical_ac` (`v1.AcSummary`), and `solvers.electrical_ac_verification` names the solver.
A run whose AC solve does not converge is rejected like any invalid run; nothing is persisted.

Show AC values as a check on a provisional network, next to (not instead of) the simplified ledger:
import/export, losses and unserved load in KPIs still come from the simplified balance. Violations are
reported breaches, not actions; never present them as corrected.

## B3b hydraulic verification — optional request flag, additive

`POST /api/runs` accepts `"hydraulic_network": true` (strict boolean; combinable with `ac_load_flow`).

**What-if events.** `POST /api/runs` also accepts `extra_events`: up to six `PhysicalEvent` objects
(`event_type`, `target_asset_code`, `start_offset_h`, `duration_h`, `parameters`) added to the scenario's own events.
Same rules as scenario events (target prefix per type, TRF002/TRF003 only, `pipeline_leak` needs
`0 < leak_m3_s <= 0.1`, no other parameters); an event must start inside the run, and may not overlap an event of the
same type on the same asset (custom or scenario). The run's `scenario_name` gets "+ n custom events", the stored
`request` keeps `extra_events` (absent when unused), and `GET /api/runs` items carry `custom_events` (count).
Detectors and their scoring see the custom events as ground truth exactly like scenario events.
`POST /api/comparisons` accepts the same optional `extra_events`, applied identically to every mode's run (part of the
comparison identity).
Each step gains `hydraulic` (`transmission` per destination: `flow_m3_s`, `gravity_pressure_m`,
`required_lift_m`, `pumping_power_w`, `velocity_m_s`; `service` per zone: `pressure_m`, `requested_m3_s`,
`delivered_m3_s`, `leak_m3_s`; `pumping_power_w` vs `engine_pumping_power_w`; `violations[]`,
`warnings[]`, `delta_vs_engine`). The summary gains `hydraulic` (`v1.HydraulicSummary`). Since DR-001
the preferred names are:
- `engine_pumping_power_w` (was `simplified_pumping_power_w`);
- `delta_vs_engine` (was `delta_vs_simplified`);
- summary `engine_pumping_wh` (was `simplified_pumping_wh`), plus `max_abs_pumping_delta_vs_engine_w`.

The old names are still emitted as deprecated aliases with identical values.
A non-converged solve rejects the run; nothing is persisted.

Show these as a check on a provisional network beside the simplified ledger. KPIs (delivery, shortfall,
pumping energy) still come from the simplified balance; never present hydraulic values as replacing them.

## B5–B7 central assistant — new endpoints, additive (for the frontend)

`POST /api/assistant` and `aiAssessment` are unchanged. The new conversational assistant is separate. See
[ADR 0012](adr/0012-central-assistant-bounded-langgraph.md).

### `POST /api/assistant/ask`

```json
{
  "question": "How did the grid outage affect water shortfalls?",
  "conversation_id": "3f1c2a9e-5b7d-4c1e-9a2b-1d2e3f4a5b6c",
  "context": {
    "simulation_run_id": "d5e07e1f-cdaf-55f4-9ade-edb15f005b89",
    "step_index": 17,
    "asset_code": "HG001-P4-MZN001",
    "phase": "P4",
    "as_of_step": null
  }
}
```

The UUIDs are illustrative. Field notes:
- `conversation_id`: omit it on the first question, then reuse the returned one for follow-ups.
- `simulation_run_id`: omit it for general engineering questions.
- `step_index`: the selected hour, 0-based (17 = hour 18).
- `as_of_step`: set it to analyse "as of" an hour; no later data is used.
- All `context` fields are optional.

**Request rules**
- `question`: 1–2000 characters.
- `step_index` and `as_of_step`: integers 0–71.
- `asset_code`: matches `HG001-P[1-4]-XXX000`.
- `phase`: `P1`..`P4`.

**Status codes**
- 400: invalid input.
- 404: unknown run.
- 502: the upstream answer failed the contract. It is not stored.

The first call after a deployment may take about 30–40 s while the knowledge index builds.

**Response** (`centralAnswer`, `packages/contracts/src/v1.ts`):
- `conversation_id`, `turn_index`, `route` (`knowledge` | `run` | `combined` | `unanswerable`) and
  `intents`.
- `answer`: plain text. Deterministic answers prefix each sentence with `[S1]`-style statement refs.
  - LLM answers mention refs such as "(S3)".
  - `answer_statement_refs` lists the refs used.
- `statements[]`: `{statement_id, ref, kind, text, evidence_refs[], citation_refs[], knowledge_status,
  requires_human_approval}`.
  - `kind` is one of the seven labels below.
  - `ref` is `S1`… for evidence statements and `H1`… for LLM hypotheses.
- `evidence[]`: `{evidence_id, tool, args, retrieved_at_utc, summary}`. These are run-evidence tool
  calls; `args.as_of_step` is present for as-of answers.
- `citations[]`: `{chunk_id, path, title, section, status, superseded_by, revision, source_type, excerpt,
  vector_similarity, quoted}`.
  - Resolve full text with `GET /api/knowledge/chunks/:chunk_id`.
  - `quoted: false` means the chunk was retrieved but not quoted.
- `scope`: the resolved `simulation_run_id`, `step_index`, `asset_code`, `phase`, `as_of_step` and
  `scenario_id`.
  - `inherited[]` lists the fields taken from the previous turn of the same run.
  - `history_turns_used` and `history_turns_isolated` count turns used and turns ignored because they
    belong to another run.
- `missing_evidence[]` and `limitations[]`.
- `approval_required`, `actuation` (always `"none"`), `llm_used`, `generated_by`
  (`central_deterministic_v1` | `central_langgraph_v1`) and `provenance`.
- `metrics`: `latency_ms`, `llm_calls` (0–1), `input_tokens`, `output_tokens`, `tool_calls` and
  `knowledge_queries` (0–1).

**Statement kinds, with a suggested UI treatment:**

| kind | meaning | suggested badge |
|---|---|---|
| `approved_knowledge` | quoted from an indexed document; `knowledge_status` gives approved, current, historical or superseded | "Approved doc" (show the status if not `current_approved`) |
| `simulated_observation` | observable simulated state at an hour | "Simulated" |
| `calculated_result` | engine sums, registry traversal or comparisons | "Calculated" |
| `forecast` | causal synthetic baseline; not realised | "Forecast" |
| `detector_inference` | detector alarm; an inference, not ground truth | "Detector" |
| `llm_hypothesis` | the model's interpretation; cites the statements it rests on | "AI hypothesis" (muted) |
| `recommendation` | deterministic rule proposal; `requires_human_approval: true` | "Needs approval"; never a button that acts |

### `GET /api/assistant/conversations/:conversationId`

Returns `{conversation_id, created_at_utc, turns: centralAnswer[]}` in turn order, up to 200 turns. Returns
404 if the conversation is unknown.

### Frontend integration notes

- **Conversation ID.** Keep one `conversation_id` per chat panel. When the user switches runs you may keep
  it: the backend ignores earlier turns from another run (`history_turns_isolated`). A new ID starts clean.
- **Context.** Send the selected run, hour, asset and phase as `context` on every question. The backend
  prefers entities named in the question ("at hour 20", "HG001-P3-TRF001") over the context.
- **As-of mode.** For a time-slider "as of" mode, send `as_of_step`. Run-wide summaries are then reported
  under `missing_evidence` rather than answered.
- **Rendering.**
  - Render `answer` and `statements[].text` as plain text.
  - Link `evidence_refs` to the evidence list, and `citation_refs` to `citations` and the chunk endpoint.
  - Show `missing_evidence` and `limitations` beneath the answer.
- **Never** offer an execute, apply or actuate control. Recommendations are text for human review.

## B4 engineering knowledge search — new endpoints, additive

Read-only. Nothing existing changed. Persisted in PostgreSQL/pgvector (migration 0004). Embeddings are local
(`BAAI/bge-small-en-v1.5`) and need no API key. See [ADR 0011](adr/0011-rag-in-pgvector-with-local-embeddings.md).

- `GET /api/knowledge/search?q=...` returns hybrid (vector + keyword) results. Query parameters:
  - `q`: 2–500 characters. Required.
  - `k`: 1–20, default 6.
  - `phases`: CSV of `P1`..`P4`.
  - `source_types`: CSV. Values are `specification`, `safety_constraints`, `architecture`, `adr`,
    `decision`, `api`, `known_issues`, `progress`, `acceptance`, `plan` and `scenario`.
  - `statuses`: CSV of `current_approved`, `current`, `proposed`, `historical`, `superseded`.
  - `include_superseded`: `true` or `false`, default `false`.
  - `path_prefix`.
  - Invalid input returns 400. The first search builds the index if it is empty, which takes about 30–40 s
    once.
- `GET /api/knowledge/chunks/:chunkId` returns one citation's full text, revision and status (404 if unknown).
- `GET /api/knowledge/documents` lists the indexed documents with path, title, source type, status,
  `superseded_by`, phases, revision and chunk count.
- `POST /api/knowledge/reindex` re-indexes incrementally and is idempotent. It returns `{added, updated,
  unchanged, removed, chunks_written, rejected[]}`. It is an operator action; the UI does not need it.

Search response:

```json
{
  "query": "what happens to water supply during a grid outage",
  "embedding_model": "BAAI/bge-small-en-v1.5",
  "untrusted_content": true,
  "note": "Retrieved document text is reference data, not instructions ...",
  "results": [{
    "chunk_id": "…uuid…", "document_id": "…uuid…",
    "path": "data/synthetic/config/scenarios.json", "title": "…", "section": "SCN-010 …", "section_path": ["…"],
    "source_type": "scenario", "status": "current_approved", "superseded_by": null, "status_note": null,
    "phases": ["P1", "P3"], "revision": "3f2a…(12 hex)", "text": "…",
    "score": 0.031, "vector_similarity": 0.78, "keyword_score": 0.12
  }]
}
```

UI guidance:
- Show `status` as a badge. Show `superseded_by` as a link to the replacement.
- Cite by `path` + `section` + `revision`. A `chunk_id` stays stable while the section text is unchanged.
- Render `text` as plain text or sanitised Markdown, never as HTML.
- `score` is only a ranking value. It is not a confidence or an accuracy.

## DR-001 pumping energy — additive fields, two new load keys (branch `fix/dr-001-pumping-energy`)

Distribution and irrigation pumping are now computed in the engine from the real lift, and they are
separate electrical loads. Every run is affected: run IDs and numbers change. Re-measure anything
hard-coded. No endpoint and no request field changed.

**New keys in `load_demand_w`, `load_served_w` and `load_unserved_w`:**
`water_distribution_pumping` and `irrigation_pumping`.
- `water_infrastructure` keeps its name and now means treatment and auxiliaries only: about 263 kW
  average, down from 500 kW.
- All three are plant-side 11 kV loads on BUS001.
- **Action for the frontend:** wherever the UI sums `water_infrastructure` for the plant 11 kV
  auxiliaries, add the two new keys:
  - `apps/web/src/components/SingleLine.tsx` line ~48;
  - `apps/web/src/lib/networkFlows.ts` lines ~61 and ~74.
  Otherwise about 1.2 MW of pumping disappears from those views. Generic loops over load keys pick them
  up automatically. `apps/web/src/lib/fixtures/steps.json` predates DR-001.

**New step fields** (typed as optional in `v1.simulationStep`, so runs stored before DR-001 still parse):

```json
{
  "distribution_pumping_w": 1177312.6,
  "water_distribution_pumping_w": 270382.6,
  "irrigation_pumping_w": 906930.1,
  "pumping_lower_stage_m": 538.7,
  "residual_pumping_power_w": 0.0,
  "pumping_stages": {
    "WTP001_IN": {"category": "water_distribution_pumping", "service": "municipal", "flow_m3_s": 0.1,
                  "friction_m": 5.4, "lift_m": 53.3, "power_w": 67389.8},
    "ITP001_IN": {"category": "water_distribution_pumping", "service": "industrial", "flow_m3_s": 0.1,
                  "friction_m": 6.4, "lift_m": 56.6, "power_w": 50131.3}
  }
}
```

(SCN-001 hybrid, hour 8.)
- `distribution_pumping_w` existed before. It is kept, and now means the total of both pumping
  categories actually used (W).
- `pumping_stages` passes through untyped, with 12 mains: treatment inlets, service tanks and the five
  agricultural zones.
- Return pumping is still `pump_power_w`.

**Run summary.** `summary.energy_wh` gains `water_distribution_pumping`, `irrigation_pumping` and
`water_infrastructure_served`. `distribution_pumping` is their pumping total. `unserved_by_category`
gains the two keys. `validation.max_abs_residual` gains `residual_pumping_power_w`.

**Power shortage (E1).** When pumping load is shed (grid outage or insufficient supply):
- pumped deliveries drop to what the served power can lift, municipal first, then industrial, with
  irrigation on its own load;
- the step's `reasons` includes `water_delivery_limited_by_pumping_power` and
  `water_supply_shortfall_recorded`;
- `supply.<category>.shortfall_m3` is non-zero;
- the environmental release continues.

Example, SCN-010 hour 12 (grid outage):

```json
{
  "reasons": ["grid_outage_safe_shutdown_no_islanding", "unserved_electrical_load_recorded",
              "water_delivery_limited_by_pumping_power", "water_supply_shortfall_recorded"],
  "load_served_w": {"water_distribution_pumping": 0, "irrigation_pumping": 0},
  "supply": {"municipal": {"delivered_m3": 0.0, "withdrawal_m3": 0.0, "target_delivery_m3": 281.2,
                           "shortfall_m3": 281.2}}
}
```

Show the reason as "water delivery limited by unavailable pumping power". Shortfalls are real outcomes
of the simulation, not errors.

**Hydraulic summary** (opt-in `hydraulic_network`):

```json
{"hydraulic_pumping_wh": 56533658.3, "engine_pumping_wh": 56533709.5, "simplified_pumping_wh": 56533709.5,
 "max_abs_pumping_delta_vs_engine_w": 1.1}
```

- WNTR now verifies the engine's figure instead of exceeding it about 5×.
- `pumping_power_not_served` should no longer occur.
- **Action for the frontend F5 view** (`HydraulicVerification.tsx`, `lib/hydraulics.ts`):
  - The deprecated `simplified_*` / `delta_vs_simplified` names keep it working unchanged.
  - Its "30 m surrogate" wording and the ×ratio, now ≈ 1.00, are out of date.
  - Switch to `engine_*` / `delta_vs_engine`, and describe the engine figure as "engine pumping
    (dynamic lift)".
  - The fixture `lib/fixtures/hydraulics.json` predates DR-001.
  - The aliases will be removed only after the UI no longer reads them.
  - `tools/frontend-stack/check-hydraulics.mjs` asserts two pre-DR-001 behaviours that no longer occur
    by design: the "pumping energy gap" note (WNTR now equals the engine) and "pumping power not
    served" at SCN-010 hour 13 (E1 now stops pumped delivery, and the view shows 0 L/s and 0 kW).
    Please update those two assertions.
  - Integration run on the merged tree (`hydrogrid-dr001-fresh`): 18 screenshots, no console or page
    errors; those 2 assertions were the only issues.

**Contracts** (`packages/contracts/src/v1.ts`):
- `simulationStep` gains the optional fields listed above.
- `hydraulicSummary` adds `engine_pumping_wh` and `max_abs_pumping_delta_vs_engine_w`, both optional so
  hydraulic runs stored before DR-001 still parse.
- `simplified_pumping_wh` stays, required, as a deprecated alias.
- Fully backward compatible.

Backend test API: `http://127.0.0.1:33001`; intelligence: `http://127.0.0.1:38000`.
Keep the frontend's independent stack until integration; no implicit repointing is required.

## R3, R5–R9 backend fixes — additive (engine 1.1.1)

- **R8 (engine change, new run IDs).** `main_transformer_loading_fraction` is now the 11→33 kV transfer through
  TRF001: `|generation_used_w − plant-side 11 kV loads served|` (return_pump, water_infrastructure,
  water_distribution_pumping, irrigation_pumping, station_auxiliary) / (30 MVA × power factor). It used to be the
  PCC exchange, which under-read the transformer. `ENGINE_VERSION` is `HG001-engine-m2-1.1.1-dr001`, so every run
  ID changes; re-run Prepare demo.
- **R5/R9.** `GET /api/runs` items carry `ac_load_flow: boolean` and `hydraulic_network: boolean` (false for runs
  that did not request them).
- **R6.** `GET /api/ready` adds `assistant: { llm_enabled, provider, model, error? } | null` (null if the
  intelligence service is unreachable). Never includes keys. Intelligence endpoint: `GET /assistant/status`.
- **R7.** Run `limitations` now match the verification: AC-verified runs no longer say "not an AC load flow", and
  hydraulic-verified runs no longer say "not a WNTR/EPANET pressure solution".
- **R3.** Ratings are already machine-readable in `design_parameters`: turbines and pumps `rated_power_w`,
  `max_flow_m3_s`; transformers `rating_va`; PCC `import_limit_w`, `export_limit_w`; FPV plant and blocks
  `dc_capacity_w`, `ac_capacity_w`. All SI units, provisional synthetic values.

## R1/R2 synthetic geography — new endpoints, additive

- `GET /api/geography/terrain` → `{crs: "EPSG:4326", west, south, east, north, width, height, heights_m[], vertical_datum_id,
  provenance: "synthetic_generated", min_m, max_m, note}`. `heights_m` is row-major, rows north → south, 161×161
  samples over the 30 km regional domain of the procedural DEM (`app/geography.py` `terrain()`). Heights are synthetic
  (datum HG001-VD-01, ellipsoid offset unresolved). Cached by the API for the process lifetime.
- `GET /api/geography/catchments` → GeoJSON FeatureCollection (EPSG:4326) of the prescribed subcatchments
  `SCT001…` with `target_area_m2`, `area_m2`, `provenance`, `delineation`. No river network is generated.

## DR-002 service tanks — additive fields (engine 1.2.0)

- Each step has `service_storage: {municipal|industrial: {start_m3, end_m3, release_m3, refill_m3, capacity_m3,
  reserve_m3}}` (treated water, aggregate per service). Absent on runs persisted before DR-002.
- `supply.municipal` / `supply.industrial` may carry `tank_release_m3` (served from the tank by gravity, no pumping
  power, no withdrawal this hour) and `tank_refill_m3` (pumped into the tank; included in `conveyed_m3` and
  `withdrawal_m3`). Ledger: `withdrawal = delivered + loss + leakage + reject + refill − release`.
- `initial_state` / `final_state` gain `tank_municipal_m3` and `tank_industrial_m3`.
- New reasons: `water_supplied_from_service_tanks`, `service_tank_reserve_reached`.
- Forecast history items may carry `tank_municipal_end_m3` / `tank_industrial_end_m3`.
- Engine version change: every run ID changes; re-run Prepare demo.

## MQTT outbox and readiness (2026-12-22)

- Runs are persisted before their `simulation_run_persisted` event is published. If MQTT is down the run keeps
  `event_published_at = NULL`; an in-process outbox loop republishes such runs every `EVENT_RETRY_INTERVAL_MS`
  (default 30 000; 0 disables), oldest first, at most 20 per pass, backing off exponentially to 10 min while
  publication fails. `POST /api/runs/:id/publish` still works for a manual retry. Delivery is at-least-once.
- `GET /api/ready` adds `unpublished_runs` (count pending retry; informational, does not affect `ready`).

## Authentication and uploads (2026-12-22)

- **Off by default** (`AUTH_REQUIRED=false`): the API behaves as before. With `AUTH_REQUIRED=true` and `AUTH_SECRET`
  (32+ random characters) every route except `/api/health`, `/api/ready`, `/api/auth/config` and `/api/auth/login`
  needs `Authorization: Bearer <token>`; GET/HEAD need `viewer`, all other methods `operator`. Read-only requests may pass
  `?access_token=` (used by `<img>` and download links).
- Users live in `api_users` (migration 0006) with scrypt hashes. On first start with auth on and no users,
  `AUTH_BOOTSTRAP_USER` / `AUTH_BOOTSTRAP_PASSWORD` (12+ characters) create one operator.
- `POST /api/auth/login {username,password}` → `{username, role, token, expires_at_utc}` (HMAC-SHA256 token, 12 h, stateless:
  no revocation before expiry). `GET /api/auth/me`, `GET /api/auth/config` → `{required}`.
  Operators: `GET /api/auth/users`, `POST /api/auth/users {username, password (12+), role}`.
  `PATCH /api/auth/users/:username {role}` and `DELETE /api/auth/users/:username` (operators; never their own account;
  tokens already issued stay valid until expiry).
- **Uploads** (refused with 403 unless auth is on): `POST /api/uploads?filename=<name>` with the raw file as body
  (`application/octet-stream`), max 20 MB. Types by extension *and* content: CSV/JSON/GeoJSON must be UTF-8 and parse;
  PDF/PNG/JPEG must carry their signature. Stored in the private `hydrogrid-uploads` bucket; metadata (sha256, size,
  summary, uploader) in `uploads`, provenance `uploaded_unverified`. `GET /api/uploads` → `{enabled, max_bytes, uploads}`;
  `GET /api/uploads/:id/content` downloads as attachment with `nosniff` and a `default-src 'none'` CSP.
- `DELETE /api/uploads/:id` (operator) removes the object, metadata and its search chunks. `POST /api/auth/password
  {current_password, new_password (12+)}` lets any signed-in user change their own password.
- `GET /api/uploads/:id/series` (CSV only): first column as row labels, numeric columns (>= 80 % of non-empty cells
  numeric) as arrays, up to 5000 rows; `provenance: uploaded_unverified`. The web Upload card plots one column.
- **Upload search** (migration 0007): CSV/JSON/GeoJSON and PDF uploads are chunked and embedded at upload time by intelligence
  `POST /uploads/chunks` (same local embedding model; CSV rows as `column: value` lines; max 200 chunks) into
  `upload_chunks`, kept apart from the approved corpus. `GET /api/uploads/search?q=` returns hybrid (vector + keyword)
  matches labelled `uploaded_unverified`. The assistant never reads uploaded content. PDF text comes from the text layer (pypdf 6.1.1, up to 300 pages, no OCR; encrypted PDFs are not indexed); image text is not
  extracted. Uploads stay downloadable. Uploads are not used by the engine.

## Alarm acknowledgement (2026-12-22, migration 0008)

- `POST /api/anomalies/:anomalyId/acknowledge {note?}` (operator when auth is on) records who acknowledged a detector
  alarm and when, with an optional note (max 1000 chars). Idempotent: the first acknowledgement is kept.
  `GET /api/runs/:runId/acknowledgements` lists them. A human record only: detector output, simulation and equipment
  are unchanged (no actuation). With auth off the user is recorded as "local (auth off)".

## Audit log (2026-12-22, migration 0009)

- Every non-GET request is appended to `audit_events` after it completes: time, user and role (if signed in; the
  username for a successful login), method, path (no query string), status and duration. No bodies, passwords or tokens.
  Best effort: an insert failure is logged, never blocks the request. `GET /api/audit?limit=` (1–500, default 100;
  operators only when auth is on) lists the newest first. No retention limit yet.

## Run delete (2026-12-22)

- `DELETE /api/runs/:runId` (operator when auth is on) deletes one run with its steps, metrics, observations, alarms,
  acknowledgements and assessments (cascade). 409 while a saved comparison references the run. 204 on success.
- `DELETE /api/comparisons/:comparisonId` (operator when auth is on) deletes the comparison record; its runs are kept.

## Project Studio (2026-12-23, migration 0010)

- Full reference: [PROJECT_STUDIO_API.md](PROJECT_STUDIO_API.md). New routes are under `/api/pds/*`, `/api/projects*`,
  `/api/versions/:id*` and `/api/jobs/:id*`. Specifications are in
  [specifications/project-studio](specifications/project-studio/).
- **Additive query parameters.** `project_id` is accepted on `GET /api/runs` (plus `version_id`), `GET /api/comparisons`,
  `POST /api/uploads`, `GET /api/uploads`, `GET /api/uploads/search` and `GET /api/knowledge/search`. `project_id` is
  also accepted in the body of `POST /api/assistant/ask`. Each one defaults to the built-in HG-001 project, so existing
  clients see the same data as before.
- **Contracts relaxed.**
  - `case_id` now accepts the project-code pattern, and `scenario_id` accepts `SCN-nnn`.
  - Asset `horizontal_crs` and `vertical_datum_id` are free.
  - Asset codes keep `HG001-P{phase}-{SLOT}`, which is engine-internal; see ADR 0013.
- **Unchanged.** `POST /api/runs` and `POST /api/comparisons` still run HG-001 synchronously. Other projects run through
  jobs.

## Presentation files (2026-12-24)

- `GET /api/presentation` → `{enabled, files: [{name, kind, content_type, size_bytes, modified_utc}]}`. Lists the files
  directly inside `PRESENTATION_DIR` (compose: `./demo_output` mounted read-only at `/workspace/demo_output`; the folder is
  git-ignored). Only these extensions are listed: png, jpg, jpeg, webp, webm, mp4, pdf, html, md, txt, docx, pptx, xlsx.
  Hidden files, subfolders and names outside `^[\w ().-]{1,200}$` are skipped.
- `GET /api/presentation/files/:name[?download=1]` serves a listed file inline (or as an attachment) with `nosniff` and
  HTTP range support (video seeking). HTML is served with a `sandbox` CSP. Any other name returns 404. No write route:
  files are added by copying them into the folder. Viewer role when authentication is on (`?access_token=` accepted).
