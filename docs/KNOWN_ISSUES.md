# Known issues

Updated 2026-12-21 after the user authorized an all-Docker stack and deferred
pgvector.

## UI upgrade U0–U11 — 2026-12-23

- **Not browser-regression-tested yet.** Type checks, the production build and screenshot checks passed during
  development; the heavy suites are listed as UI-T1…UI-T20 in [HEAVY_TESTS.md](HEAVY_TESTS.md).
- **Check scripts changed with the UI.** The hour slider and nav labels changed (see FRONTEND_GUIDE §4). The scripts
  were updated but not re-run.
- **Fixed during the heavy tests:** drei `Html` labels caused "synchronously unmount a root" warnings and a
  `removeChild NotFoundError` (replaced by `components/Labels3D.tsx`); one ArrowRight on the hour slider moved two hours
  (global shortcut also fired); the assistant sent run questions without a recognised keyword ("Give me an overview of
  this run", "Are we losing water anywhere?") to documents only (now `combined` when a run is selected).
- **Presentation chapters without data.** HG-001 has no SCN-006 or SCN-010 runs, so the chapters that need them show a
  "no run" message instead of invented values. Create those runs to fill them.
- **Not implemented:** GLB/glTF equipment models (the asset viewer uses illustrative procedural geometry, labelled),
  area measurement on the map (distance and elevation only), WebXR, PWA/offline caching.
- **Audio (A0–A7) limits:**
  - All sounds are procedural textures, not recordings.
  - There is no wind data, so wind is silent.
  - There are no breaker-transition sounds: the engine models no switching.
  - Background tabs are silent.
  - Twin spatial positions cover the 2-unit representative scenes.
  - Speech voices depend on the browser.
  - Sound quality has not been verified by ear in automated tests.

  See [specifications/INTELLIGENT_AUDIO_SPECIFICATION.md](specifications/INTELLIGENT_AUDIO_SPECIFICATION.md) §6.
- **Geometry is illustrative.** Site-block and asset-viewer shapes are schematic; positions come from the registry and
  terrain, values from the selected run.
- **External basemaps** need user consent, are disabled offline, and carry their providers' terms; EOX s2cloudless is
  CC BY-NC-SA 4.0 (non-commercial only). See [ui-upgrade/ASSET_LICENCES.md](ui-upgrade/ASSET_LICENCES.md).

## Project Studio (HG-PDS v1.0) — 2026-12-23

See [PROJECT_STUDIO_API.md](PROJECT_STUDIO_API.md) and [specifications/project-studio](specifications/project-studio/).

**Engine scope.**

- **Topology.** T2 is supported: 1 upper and 1 lower reservoir, 1–4 identical turbines, 1–4 identical
  return pumps, 1–10 FPV blocks, 1 main and 2 distribution transformers, 4 municipal, 1 industrial and 1–5 agricultural
  zones, and the 4 treatment roles. Anything else is rejected at L6, never adapted. A single-reservoir plant without
  pumped return is a different system model, not a parameter change, and is not supported. The unit-unavailable
  detection rule is skipped for single-unit stations (there is no twin unit to compare against).
- **Weather.** When `weather.csv` / `solar_weather.csv` cover all 8,760 hours of 2025, the engine uses them as given:
  per-catchment rainfall, area-weighted air temperature, RH, wind and (if supplied) reference ET; GHI is split with
  ERBS and transposed to plane-of-array. Run summaries record `forcing_source` (`project_upload_*`). With partial
  coverage the series is not used: an L3 warning says so and the monthly climatology plus synthetic hourly weather apply
  (pvlib clear-sky for solar). The pre-2025 warm-up is always synthetic. Gaps are never interpolated or filled.
- **Demand.** `electrical_demand.csv` drives the load profile: a full-year series is used hour by hour; otherwise the
  mean day by UTC hour is used. Without demand rows the HG-001 cosine profile applies, with an L3 warning. An L5 warning
  flags a profile mean more than 10 % from the loads' stated average. `display_timezone` comes from the manifest.
- **Calendar.** Only the 2025 calendar can be simulated.
- **Copied method settings.** Dispatch rules, telemetry, climate multipliers, solver blocks and event offsets are copied
  from HG-001 into every bundle.

**Identities.**

- Engine-internal slot codes `HG001-P{phase}-{SLOT}` are kept for every project. They are mapped to project asset IDs via
  `source_ids` / `design_parameters.source_asset_id` (ADR 0013).
- Run IDs changed for HG-001 as well, because the code hash includes `forcing.py`. The demo must be re-seeded.

**Data, knowledge and AI.**

- Kit documents in `.md` and `.txt` are not indexed into upload search, because the upload service allows only CSV,
  JSON, GeoJSON, PDF, PNG and JPEG. Kit document indexing also needs object storage configured.
- The approved RAG corpus is HG-001 only. Knowledge search for any other project returns no results, by design: there is
  no cross-project fallback.
- Terrain relief and inspection imagery exist only for built-in HG-001; project twins render flat and have no
  inspection images.
- Central AI (`/api/assistant/ask`) names the project, its data mode and its project asset IDs; engine slot codes in
  the answer text are replaced by the project's IDs. Chat history in the browser is kept per project.
- `POST /api/runs/:id/forecast` and `POST /api/assistant` (B1 assess) run against the run's own version bundle.
- Project reports (`GET /api/versions/:id/report`) are HTML for print / save as PDF, plus CSV; no server-side PDF.
- `POST /api/assistant/ask` answers **409** for a non-built-in project without a frozen version, so it never falls back
  to HG-001 evidence.

**Jobs.**

- Cancellation takes effect only at stage boundaries. The engine call cannot be interrupted, and a cancel request made
  once persistence has started has no effect.
- The job worker is in-process and claims jobs with SKIP LOCKED. Its startup step marks every `running` job as failed,
  which is only safe with one API process.

**Uploads and tooling.**

- The API dev container has no hot reload; rebuild or restart it after API changes.
- Project Studio has automated tests in `services/intelligence/tests/test_pds.py` and the API integration suite
  (version report). The remaining manual acceptance checks are listed in HEAVY_TESTS.

## Forecast schedule and DR-002 follow-ups — 2026-12-22

- **Hourly schedule.** Forecasts carry an advisory hourly mode schedule: each hour tries every automatic mode and
  finishes the day on the best fixed mode (one-step policy rollout). It never ranks worse than that fixed mode, but it
  is not a global optimum, manual fractions are not searched, and it adds about 0.5 s per forecast.
- **Authentication.** Optional (`AUTH_REQUIRED`), local accounts, stateless 12 h tokens without revocation, no
  lockout yet (password change uses a plain browser prompt), tokens in browser sessionStorage. Not reviewed for internet exposure; keep the API on
  loopback. MQTT, MinIO and the database are not covered by it.
- **Uploads.** CSV/JSON/GeoJSON and text-layer PDFs are searchable in a separate, unverified upload search (not the assistant's corpus);
  scanned PDFs and images are not OCR-read; no use as model input, no virus scanning.
- **MQTT outbox.** Unpublished run events (`event_published_at` NULL) are retried every 30 s
  (`EVENT_RETRY_INTERVAL_MS`, 0 disables), oldest first, with exponential backoff to 10 min while the broker is down.
  Delivery is at-least-once (consumers dedupe on `simulation_run_id`); one API process is assumed, as for the turn
  queue. Demo-reset events are not retried. Still no telemetry streaming over MQTT.
- **What-if events.** Custom events reuse the five modelled event types only (trips, grid or transformer outage,
  MZN001 leak); no sensor faults, demand changes or new targets. Forecasts from a what-if run hold only outages known at
  the cutoff, as for scenario events.
- **District meters and tanks.** MZN001/IND001 flow is metered downstream of the service tanks (refill excluded,
  tank release included). Before this fix, refill after the SCN-010 outage raised a false leak alarm.
- Stale M5 notes below: terrain (F6 DEM), Three.js twins (F3), code splitting and inspection/anomaly tabs (M6) are
  now built; see FRONTEND_PROGRESS.md.

## B5–B8 central assistant — 2026-12-22 (branch `feature/advanced-central-intelligence`)

- **Intents.** Intents and entities are keyword and regex rules. Unusual phrasing can route to
  knowledge-only; the missing run evidence is then reported, not guessed.
- **Number check.** The check on LLM numbers is conservative. It rejects derived values such as ratios,
  even correct ones; in the live run 1 of 12 answers was rejected this way. The fallback is deterministic
  and grounded but terse.
- **Unanswerable questions.** A section is quoted only if it shares the question's distinctive terms (generic
  HG-001 words such as water, reservoir or grid do not count); otherwise the answer reports that no document
  matched. The check is lexical: a correct section phrased with entirely different words can be skipped.
- **Evaluation size.** The B8 set is small (12 retrieval queries, 14 answer cases) and synthetic.
  Its numbers are counts, not accuracy.
- **Concurrent turns.** The API queues questions per conversation (one API process), so simultaneous questions
  no longer collide on the turn index. With several API replicas the collision could return; it would then need
  a database lock.
- **Follow-ups.** A follow-up with "that"/"it" keeps the previous turn's intents and gives the LLM the previous
  question (untrusted) to resolve the reference; resolution is still rule-based, not semantic.
- **Unaccounted-water pumping energy.** It includes normal distribution losses, so it is an upper bound for
  any leak share.
- **Pre-DR-001 runs.** Runs persisted before DR-001 have no per-stage pumping data. Re-run them to get the
  pumping breakdown.

## B4 engineering knowledge RAG — 2026-12-22 (branch `feature/advanced-central-intelligence`)

- Retrieval quality is measured in B8, not assumed. A dense paragraph that mixes several limits can rank
  below broader sections, because chunks are up to 1 200 characters.
- Status labels come from document status lines and manifest overrides. A document that becomes
  superseded without stating it needs a manifest entry.
- The first index build takes about 30–40 s on CPU, triggered by the first search. The intelligence image
  is about 3.0 GB.
- The secret screen is pattern-based: deny globs plus key shapes. It is a guard, not a guarantee. Restricted
  datasets must stay out of the allowlisted paths.

## DR-001 pumping energy — 2026-12-22 (merged to `main`, PR #8)

Pumping energy is now computed from the dynamic lift, and pumped deliveries are limited by the pumping
power actually served (E1); see [DR-001](decisions/DR-001-distribution-pumping-energy.md) and
[ADR 0010](adr/0010-dynamic-lift-pumping-energy.md).

Open:
- The transmission mains are radial and their sizes and residual pressures are provisional.
- One provisional efficiency (75%); no pump curves or variable-speed drives.
- Treatment load is a profile, not driven by flow.
- Service tanks: credited since DR-002 with provisional levels (80 % start and target, 20 % reserve), aggregated
  per service; per-tank hydraulics, refill rate limits and water quality are not modelled. Refill is limited by
  treatment headroom, so tanks take about 16 h to recover after a 4-hour outage (SCN-010).
- `case.json` `provisional.distribution_head_m` (30 m) is kept for contract compatibility but is unused.

No capacity was changed, and none is proposed.

## Backend B1 track — 2026-12-22

Optional LLM orchestration and approved shared integration are implemented on the backend feature
branch; live Anthropic inference was verified on 2026-12-22 with two requests (not an evaluation). Citation checks establish evidence identity,
not independent factuality. Assistant history is retrospective, not as-of forecasting. See
[BACKEND_PROGRESS.md](BACKEND_PROGRESS.md) for tests, limits and integration requirements.

## Backend B2 track — 2026-12-22

Causal 24 h forecasts and fixed-mode advisory ranking are implemented (see BACKEND_PROGRESS.md).
Open: persistence-based synthetic assumptions, no skill evaluation or prediction intervals, no optimal
hourly schedule, no frontend view, large response (full engineering trace). Evaporation may take upper
storage slightly below minimum when releases have stopped (consistent with engine validation).

## Backend B3b track — 2026-12-22

Opt-in hydraulic verification is implemented (see BACKEND_PROGRESS.md). Open: pipe sizes, roughness, tank levels,
pressure zones and residual pressures are provisional, not designed; breaches are reported but not corrected.
The capacity issue raised here (pumping about 5x the 30 m surrogate, and pumped water delivered during
a grid outage) was decided as DR-001 Option B + E1 and is implemented on `fix/dr-001-pumping-energy`
(section above). Tank dynamics,
transients, quality and wastewater hydraulics are not simulated. Fault-detection delay varies with the noise draw
(SCN-006 over 2 h in 17.5% of 200 draws); the M6 test now checks 20 pinned draws.

## Backend B3a track — 2026-12-22

Opt-in AC load-flow verification is implemented (see BACKEND_PROGRESS.md). Open: network impedances,
transformer losses, power factors and load split are provisional, not approved; breaches are reported but
not corrected (no AC re-dispatch); the energy ledger still uses the 2% loss surrogate, which overstates AC
losses about 2.4x on this network; with one distribution transformer out, the simplified capacity rule
allows about 4-5% AC transformer overload. No islanding. WNTR hydraulics not implemented.

## Implementation update (M0)

Legacy JSON has moved to data/synthetic/legacy; generators write
data/generated/legacy. Historical root generated files are not current truth.
Approved L0 case/config and v1 metric/request/config contracts are implemented;
the baseline reproduction and cross-runtime fixture tests pass. Geography/assets,
forcing, the authoritative engine and all subsequent milestones remain pending.
Exact coordinates, lower flood/crest and vertical offset remain unresolved or
explicit provisional inputs. (Superseded: the representative registry was accepted
at M2; see the M2 section above.)

## Open items after M7 (MVP complete)

Product decisions still open: LLM provider for the assistant (deterministic today); optional
basemap/terrain credentials; whether to add Three.js equipment views, 24 h forecasting, sensor-fault
injection and a held-out inspection set before any wider demo. Engineering items from the
specifications remain provisional (coordinates, lower flood/crest, spill ratings, line/pipe
parameters, efficiency maps); no pandapower/WNTR solvers [B3a adds an opt-in pandapower AC verification; B3b an opt-in WNTR hydraulic verification]; no authentication or production images.

- First request after a Docker Desktop restart can be slow (one 17.8 s observation, not
  reproducible warm); prepare the demo before presenting.
- In the dense eastern equipment cluster, a selected asset's label can overlap the lower-reservoir
  label; alarm labels are placed clear of the cluster.
- The clean-start acceptance stack builds its own images and needs ~41 s plus free ports
  13001/15173/15440/18000/19000-19001/11883.

## Implementation update (M6)

- No LLM: the assistant is deterministic keyword routing over evidence tools; the provider is
  undecided (user choice). No 24 h forecasting tool yet (reported as unavailable). [B2: implemented 2026-12-22.]
- Detectors are rule-based and tuned to the synthetic design (e.g. flat municipal demand makes
  the leak residual very clean); no sensor faults (bias, drift, dropout) are injected yet.
- 37 % of channels have no simulated source (null/missing); the representative registry has
  only one district meter and one distribution-transformer sensor, so some faults are
  unobservable by design.
- Inspection uses 16 procedural 512 px images; analyzer thresholds were set on the same images
  (no held-out set) — agreement is not an accuracy claim. No upload pipeline for real images.
- The API uses the MinIO root account for the inspection bucket (local development only).
- Config changes alter run IDs (input hashes are part of run identity); runs from earlier
  inputs remain as separate historical runs.

## Implementation update (M5)

- Demo reset deletes all persisted runs and comparisons, including any created
  manually; there is no per-user scoping or undo (runs are deterministic and can be
  regenerated). It is disabled unless ALLOW_DEMO_RESET=true and has no
  authentication beyond the confirmation phrase and loopback binding.
- Comparison explanations are deterministic templates over KPIs; they do not
  rank modes or recommend actions.
- The demo set uses fixed 48 h windows from the 2025 synthetic forcing year.

## Implementation update (M4)

- Visually reviewed since M5 with the standalone headless check
  (tools/visual-check): all seven screens render, Cesium draws, no console/network
  errors. It found and fixed: a ~1e-9 W unserved-load round-off in the engine
  (shown as red "100.0%"), overlapping chart labels, indistinguishable mode colours,
  map labels colliding, and single-line bus labels crossed by wires.
- No basemap or terrain: assets are drawn on a plain globe at small fixed heights.
  Optional external imagery/terrain needs credentials and an explicit decision.
- Three.js equipment views (four representative models) are not built yet.
- Inspection and anomaly-detection tabs are placeholders labelled "Planned · M6";
  Central AI shows evidence only, with no LLM.
- Single bundle of ~5.6 MB (Cesium + ECharts); no code-splitting yet.
- No browser/component test suite; UI logic tests use Node type stripping (not
  type-checked separately from the main build).

## Implementation update (M3)

- No authentication or authorization on the API; it is bound to loopback for local
  development only. Uploads remain disabled.
- (Resolved 2026-12-22: outbox retry loop, see the top section.) MQTT publication has no outbox or background retry; unpublished runs need
  `POST /api/runs/:id/publish`. MQTT carries run-completed events, not telemetry
  replay yet.
- Operational tables are not partitioned; per-step records are JSONB alongside
  typed columns (Parquet truth datasets are future work).
- A POST /api/runs always asks the engine to recompute before the idempotent insert
  (about 0.2–0.9 s per 48 h run); results are deduplicated, not cached ahead.
- Integration tests need the Compose services and create/drop `hydrogrid_m3_test`
  using the database superuser from .env.

## Implementation update (M2)

- Electrical network is a simplified active-power balance with a 2% loss surrogate;
  no voltages, reactive power or line flows (pandapower not installed). Transformer
  loading uses the 0.95 power-factor target.
- Water network is a mass balance; no pressures, service tanks or EPANET leak
  hydraulics (WNTR not installed). Wastewater is same-step, reuse disabled. Leakage
  scales with served fraction; municipal delivery is split evenly across four zones.
- Dispatch is rule-based; the 24 h lookahead and candidate scoring are deferred. [B2 adds an advisory
  24 h fixed-mode ranking; run dispatch itself is still rule-based.]
  Pump policy (FPV allocation capped by import headroom) is provisional (ADR 0006).
- Head is start-of-step explicit; analytic reservoir curves are used (M1 terrain
  curves agree within tolerance). Initial transit is zero at run start.
- Demand profiles are provisional daily raised-cosine shapes (no weekly/seasonal
  variation); agricultural water is uniform hourly.
- Drought is represented by low initial storage only; forcing is the 2025 normal
  year. Runs must lie within 2025 (forcing year).
- Results are not persisted and MQTT is not published until M3.

## Implementation update (M1)

- Hydrology deep loss (0.04/day of groundwater, ~820 mm/year, ~33% of rain) is a
  screening calibration closure, not a measured aquifer loss. The model has no
  interception or groundwater-fed ET, so actual ET (~650 mm) is well below the
  1200 mm reference. Revisit if those processes are added; only the normal year
  is screened (drought/wet runoff not yet tested).
- Subcatchments are prescribed radial partitions verified by D8 reachability,
  not delineated from the DEM. Lower local catchment remains zero.
- Registry is an 84-asset representative subset; positions and routes are
  provisional waypoints. Acceptance awaits M2 solver mapping. Registry and
  geometry hashes depend on locked pyproj/shapely versions; tests check the
  float-free identity hash only.
- Generator runs only inside Docker (GIS wheels need native libraries). Failed
  runs leave `.staging-*` folders with `failed-*.json` reports for diagnosis;
  delete them once reviewed.

## Setup limitations

- pgvector 0.8.0 is enabled (ADR 0009): `infrastructure/docker/db.Dockerfile` compiles it from a
  checksum-pinned source archive on top of the pinned PostGIS 3.7 Alpine image, and API migration 0003
  creates the extension. The first image build needs network access to Alpine mirrors and GitHub; an
  offline machine needs the built image transferred. The API will not start on a database without
  pgvector (migration 0003 fails). Vector-backed RAG itself is still not implemented.
- Host port 5432 was occupied. HydroGrid PostgreSQL uses 5440; GENGIS uses 5433.
  HydroGrid API uses 3001, avoiding GENGIS's 3000.
- MinIO works locally with a cached September 2025 release pinned by digest.
  The original April 2025 Docker Hub image and its Quay counterpart could not be
  pulled. Fresh-machine availability of the replacement digest is unverified;
  transfer it from a trusted source or set an approved MINIO_IMAGE override.
- Images are for local development. Vite/tsx and dev dependencies are included;
  production deployment, image support/security review and authentication remain
  separate work. MQTT is anonymous but published only on loopback.
- Starlette's test client emits a deprecation warning for httpx. Tests pass.
  pnpm skips esbuild's install script; installed platform binaries build correctly.
- No JavaScript unit/browser test suite exists. API build is a TypeScript check.
  Shared contracts have no independent build command.
- Health endpoints report scaffold availability, not business/infrastructure
  readiness. Compose DB health gates startup; that is not feature integration.
- Existing persistent volumes do not rerun init.sql; use migrations for changes.

## P0 implementation gaps

Historical (pre-M2). The integrated engine, four modes, faults, boundary tests,
delayed transit and UTC envelopes are now implemented; remaining gaps are the
dispatch API/dashboard integration, persistence, scenario comparison UI, GIS and
AI orchestration (M3–M7). Items below describe the legacy illustrative script.

- Four modes exist only in an illustrative standalone script. No integrated
  dispatch API/dashboard, persisted scenarios or bounded orchestration exists.
- Shared output schema requires mode/reasons; generator rows omit those fields.
  Generated files are illustrative data, not validated API payloads.
- Only a fixed 48-hour profile is simulated. Pump faults, dedicated drought/heavy
  rain, downstream-shortfall reporting and comprehensive full/empty/reserve tests
  remain missing.
- Return water is booked at step end and affects the next iteration; explicit
  phase-to-phase delayed-feedback contracts are not implemented.
- Five passing baseline tests do not establish P0 constraint correctness for all
  inputs or manual requests. No real-world model accuracy is claimed.
- Daily output has date fields instead of shared UTC timestamp envelopes, and no
  GIS assets are generated.
- Phase models, forecasts, persistence integration, secure uploads, GIS/equipment
  views, real-data adapters, RAG and LLM orchestration are still planned.

No real infrastructure actuation is permitted. See the approved closed-loop
requirements before implementing features.

## Engineering implementation risks
Legacy case/config/contracts require migration; exact asset coordinates, lower flood/crest, spill capacity, intake/pipe/line parameters, equipment maps, transit times, exposed basin/lower catchment accounting, demand profiles, reuse and solver tolerances remain provisional. Specialist solver and AI dependencies/credentials unverified. See [implementation plan](specifications/07-implementation-plan.md). Do not claim fallback results are specialist solver results.
