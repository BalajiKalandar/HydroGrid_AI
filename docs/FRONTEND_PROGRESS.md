# Frontend progress (feature/frontend-digital-twin)

> Working on the frontend now? Start with [FRONTEND_GUIDE.md](FRONTEND_GUIDE.md); this file is the milestone history.

Owner: frontend agent (UI/UX, GIS, engineering digital twins). Scope: `apps/web` only, plus the isolated
dev-stack override in `tools/frontend-stack/`. No changes to `apps/api`, `services/intelligence`,
migrations, synthetic configuration, shared contracts, `package.json` dependencies or `pnpm-lock.yaml`.

## Status

| Milestone | State | Summary |
|---|---|---|
| F1 Professional UI/UX | done | Dark control-room design system, new shell/navigation, KPI tiles, status indicators, chart system, playback timeline |
| F2 Advanced GIS | done | Dark Cesium map, registry network layer with engine-driven animated flows, 2D / 3D relief, layers, hover tooltips, fly-to, legend, playback overlay |
| F5 Hydraulic network verification | done | WNTR pressures, pumped-main lift/power and breaches on P4, pumping-energy gap vs ledger (DR-001) |
| F4 Backend intelligence in the UI | done | AC load-flow verification (P3), 24 h forecast with mode ranking (Operations), LLM / rules authorship on Central AI |
| GIS verification overlay | done | Overview map coloured by AC loading / voltage or hydraulic pressure / lift for verified runs, with exception labels and a worst-first list |
| Performance pass | done | Lazy screens and Cesium map, modular ECharts, map / twin render loops paused off screen or in a hidden tab, reduced-motion support |
| DR-001 frontend follow-ups | done | Pumping loads on the plant 11 kV bus (single-line, map flows, P3 load chart), P4 water vs irrigation pumping split, F5 view on `engine_*` names |
| F3 Engineering twins | done | Three.js / R3F twins for dam + hydropower, floating solar, pooling substation and return pumping, driven by engine steps, telemetry and alarms |
| UI upgrade U0–U11 | built, heavy tests pending | Design tokens and themes, command palette, timeline, project DEM terrain, consent-based basemaps, site block, phase workspaces, simulation lab, AI orb, Studio gallery, asset explorer, presentation mode, quality presets; see [ui-upgrade/MILESTONE_REPORT.md](ui-upgrade/MILESTONE_REPORT.md) |
| Project Studio (HG-PDS v1.0) | built, not browser-tested | Five Project Studio screens, header project/version selector, project-scoped queries, project twins run via jobs |

## F1 — Professional UI/UX (2026-12-22)

Completed:

- **Design system** (`src/style.css`, `src/components/ui.tsx`, `src/lib/palette.ts`): semantic Tailwind v4 tokens
  (canvas/panel/line/ink/accent/status); `Card` panels with icon + subtitle, `Stat` KPI tiles (accent bar, number/unit
  split, status icon + label — never colour alone), `Badge`, `Status` (dot + icon + label), `PageHeader`, `Button`,
  shared `TABLE` style.
- **Validated colour system**: series colours follow the entity (hydro, solar, pump, import, export, reservoirs, water
  categories, load categories, dispatch modes) and were checked with the dataviz palette validator against the panel
  surface `#111b26` (dark): all used stacking orders pass CVD and normal-vision separation and 3:1 contrast. Dispatch
  modes use the three hues that pass all-pairs; the fourth (manual) is neutral + dashed.
- **Shell**: grouped navigation rail (System / Phases / Control room) with phase colours, captions, collapse, and a
  live per-phase count of detector alarms active at the selected hour; header with API/simulation status chips and run
  selector (mode colour dot).
- **Playback timeline**: first/prev/play/next/last, speed 0.5–4×, a track aligned with the slider showing simulated
  daylight (POA > 0), detector-alarm hours and midnight ticks; click the track to jump.
- **Charts** (`TimeChart`): dark theme, crosshair tooltip, click-to-seek (moves the shared hour), legend clear of the
  axis titles, data-table toggle on every chart. **Dual-axis charts removed**: series that used a second y-axis now
  render as a stacked second panel sharing the time axis (storage upper/lower, inflow/rain, pump/lower storage).
- **Screens**: all seven restyled on the shared primitives. Overview adds a "System now" panel (selected-hour values
  with share of rated capacity/limit) and an active-alarm list. Phase screens get tab icons and an alarm badge on the
  Anomalies tab; Decision Support shows per-rule activity bars across the run (click to jump). P2 unit-status cards,
  P4 fulfilment bars. Single-line diagram: dark style, status legend and **animated active-power flow** whose
  direction and width follow engine values (no animation when the value is zero).
- Preserved: all seven screens, four dispatch modes, shared run/hour/asset state, all accessible names used by
  `tools/visual-check` and `tools/acceptance`.

Not changed / limits: the map is only re-tinted for the dark theme (F2 reworks it). Capacity bars in "System now" use
the rated values already shown in the UI (12 MW hydro, 8 MW AC FPV, 10 MW pumps, 15/25 MW import/export limits).

Tests (2026-12-22): `pnpm --filter @hydrogrid/web build` (tsc + vite) passes; web unit tests 7/7; headless visual check
against the isolated stack: **12 screenshots, 0 issues**.

Screenshots: [overview](frontend/screenshots/f1-01-overview.png) ·
[P1](frontend/screenshots/f1-02-p1-watershed.png) · [P3 single-line](frontend/screenshots/f1-04-p3-electrical.png) ·
[Operations](frontend/screenshots/f1-06-operations.png) · [P4 anomalies (leak)](frontend/screenshots/f1-10-m6-p4-anomalies.png)

## F2 — Advanced GIS (2026-12-22)

Completed:

- **Network layer from the registry graph** (`/api/registry/graph`): the 36 electrical, 42 hydraulic and 2 mechanical
  connections are drawn as schematic links between asset anchors (points, polygon centroids, pipeline start/end).
  Monitoring and containment relations are not drawn as flows.
- **Engine-driven animated flows** (`src/lib/networkFlows.ts`, `src/lib/cesiumFlow.ts`): each link maps to one named
  engine field of the selected step (e.g. `hydro_unit_flow_m3_s[i]`, `pump_unit_flow_m3_s[i]`, `solar_block_ac_w[i]`,
  `export_w − import_w`, `supply.*`, `wastewater.*`). Pulses travel in the direction of transfer (sign reverses the
  link, e.g. grid import), speed/width follow a log-scaled activity; zero or unmapped links are drawn dashed and idle.
  Where the engine has a single aggregate number for parallel links (catchment runoff, irrigation zones, feeder-3
  consumers), every link shows that aggregate, drawn thinner/dimmer and labelled "aggregate" in the tooltip — no
  per-link split is invented. Water = cyan, return pumping = orange, power = yellow.
- Penstock and return pipeline animate along their registry routes from turbine / pump flow; reservoir fill from
  storage ÷ registry `capacity_m3`; FPV block fill from `solar_block_ac_w` ÷ registry `ac_capacity_w`.
- **Views and camera**: 2D map (Web Mercator) and **3D relief** that places every asset at its registry elevation
  (synthetic datum) with adjustable vertical exaggeration (1–8×) — explicitly not a terrain surface (see R1). Fit to
  case area; selecting an asset elsewhere (single-line diagram, tables) flies the map to it; map clicks do not move
  the camera.
- **Layers** toggle (catchments, water network, electrical network, state labels); **hover tooltips** for assets
  (live engine values) and links (flow, direction, engine field, aggregate/schematic note); collapsible **legend**;
  **playback overlay** (play/pause, simulated time) driving the shared timeline. Facility labels appear only when
  zoomed in; alarm labels stay white-on-red beside the cluster.
- Offline: no imagery, terrain or ion token; everything renders from local API data.

Tests (2026-12-22): build passes; web unit tests 8/8 (new: network flows come only from engine fields, with
direction, and unit pump flows sum to the pipeline flow); stock visual check 12 screenshots / 0 issues; new
`tools/frontend-stack/check-frontend.mjs` (2D water priority, hover tooltip present, 3D relief, grid priority,
playback advances): 5 screenshots / 0 issues.

Screenshots: [2D water priority (pumping)](frontend/screenshots/f2-map-2d-water-priority.png) ·
[2D grid priority (turbine + export)](frontend/screenshots/f2-map-2d-grid-priority.png) ·
[3D relief](frontend/screenshots/f2-map-3d-relief.png) · [cross-screen selection](frontend/screenshots/f2-cross-screen-selection.png)

Known limits: links are straight schematic connections (no surveyed routes except the two pipelines); dense eastern
equipment cluster still crowds labels at full-extent zoom; continuous rendering at 30 fps while the map is visible.

## F3 — Engineering digital twins (2026-12-22)

Completed:

- **Four equipment twins** (`src/components/twins/`, React Three Fiber + drei `OrbitControls`): dam and hydropower
  station (both reservoirs, intake, penstock, two Francis units), floating solar plant (10 FPV blocks, inverters and
  collector), pooling substation and grid connection (11 kV / 33 kV buses, main TRF, T2/T3, feeders, PCC), return
  pumping station (two pumps, suction from the lower reservoir, return pipeline). Geometry is representative and
  labelled "not to scale".
- **State only from the engine** (`src/lib/twins.ts`): every value comes from the selected step
  (`hydro_unit_power_w/flow/status`, `solar_block_ac_w`, `poa_w_m2`, `main_/distribution_transformer_loading_fraction`,
  `import_w`/`export_w`, `pump_unit_power_w/flow/status`, storage and levels, `active_events` trips/outages). Rotation and
  particle speed show load or flow as a fraction of the registry rating, explicitly a visual cue and not shaft speed.
  Status colours, faulted/tripped beacons and grid-outage de-energised buses follow the engine state.
- **Connected to asset IDs**: clicking a component selects the asset on every screen (shared store); the side panel
  shows engine state for the hour, telemetry from `/observations` (unsimulated channels shown as "not simulated", not
  zero), detector alarms for the asset group, health, latest inspection image and active engine decisions, with an
  "advisory view only; nothing here actuates equipment" note.
- **Placement**: P1 (dam), P2 (dam / floating solar toggle), P3 (substation, under the single-line diagram), P4 (pumping);
  "Open 3D twin" in the asset panel opens the matching twin in a dialog from any screen.
- Twins are code-split (`React.lazy`, ~920 kB chunk loaded only when a twin is shown) and guarded by a WebGL error
  boundary. Scene labels are canvas-texture sprites (no extra React roots), which removed the unmount/`removeChild`
  errors the first version produced with DOM labels.

Tests (2026-12-22): `tsc` and production build pass; web unit tests 9/9 (new: twins map assets to views and take
state from the engine step); stock visual check 12 screenshots / 0 issues; `check-frontend.mjs` with
`FE_EXTRA=/fe/check-twins.mjs` (P1–P4 twins, solar toggle, twin dialog from the single-line diagram, console and page
errors captured): 11 screenshots / 0 issues.

Screenshots: [P1 dam](frontend/screenshots/f3-twin-p1-hydro.png) · [P2 dam](frontend/screenshots/f3-twin-p2-hydro.png) ·
[P2 floating solar](frontend/screenshots/f3-twin-p2-solar.png) · [P3 substation](frontend/screenshots/f3-twin-p3-substation.png) ·
[P4 pumping](frontend/screenshots/f3-twin-p4-pumping.png) · [twin dialog (return pump)](frontend/screenshots/f3-twin-modal-pump.png)

Known limits: where a rating is missing from registry design parameters the twin uses a documented display fallback
for the visual fraction only (see R3); no per-component thermal or vibration model (channels the engine does not
simulate stay "not simulated"); twins render continuously while visible.

## F5 — Hydraulic network verification (2026-12-22)

Surfaces Codex's B3b WNTR check (`hydraulic_network` runs) on P4 Water, using only existing API responses.

- **Run summary** (`summary.hydraulic`): hours solved, hours with violations (by kind), service pressure range against
  15–40 m, max velocity against the 2 m/s warning, max pump lift, and pumping energy needed by the hydraulic check
  versus the engine ledger with the ratio. When they differ, a note states the gap (SCN-001 hybrid 48 h: 56.5 vs
  11.4 MWh, ×4.97), that the balance and KPIs are not changed by the check, and that decision DR-001 is open.
- **Selected hour** (`step.hydraulic`): pressure, delivered/requested and leak for the 5 demand nodes (band bar), and
  the 12 pumped mains grouped into raw water / treated water / irrigation with flow, velocity, lift and power, stage
  subtotals, total vs ledger and difference; violations and warnings (e.g. `pumping_power_not_served` in the grid
  outage). Rows select the registry asset (`HG001-P4-…`).
- **Charts**: service pressure envelope with limits; pumping power needed stacked by stage with the ledger dashed.
- Limits, stages, pipe lengths/diameters and the 30 m / 75 % ledger assumption come read-only from
  `data/synthetic/case.json` and `config/water_network.json`. Re-run with hydraulic verification (keeps existing
  flags, shared `RerunButton` with the AC view); New run form has a hydraulic checkbox. Stage colours aqua/blue/yellow
  validated (dark surface, all checks pass).

Tests (2026-12-22, on `main` @ aac8320): `tsc`, production build and web Docker image pass; web unit tests 15/15
(new: every engine element covered, stage power sums to the engine total, limits from config, outage and leak cases,
re-run keeps flags); stock visual check 12/0; `check-frontend.mjs` with
`FE_EXTRA=/fe/check-twins.mjs,/fe/check-intelligence.mjs,/fe/check-hydraulics.mjs` 18 screenshots / 0 issues.

Screenshots: [summary + gap](frontend/screenshots/f5-hydraulics-summary.png) · [hour detail](frontend/screenshots/f5-hydraulics-hour.png) ·
[grid outage, pumped delivery limited](frontend/screenshots/f5-hydraulics-outage.png) (refreshed after DR-001)

## DR-001 frontend follow-ups (2026-12-22, branch feature/frontend-performance, on `main` @ e1353e4)

Applies the frontend actions Codex listed in `docs/BACKEND_API.md` after DR-001 (Option B + E1, PR #8).

- **Plant 11 kV loads**: `water_distribution_pumping` and `irrigation_pumping` are added wherever
  `water_infrastructure` was summed for BUS001. Single-line box "Water plant loads" (`PLANT_AUX` in
  `lib/singleLine.ts`). Map flows: BUS001→TRF001 = generation − all plant 11 kV loads, BUS001→FDR003 includes
  both pumping loads, FDR003→plants adds water distribution pumping, FDR003→farm zones adds irrigation pumping.
  Without this about 1.2 MW of pumping was missing from those views.
- **P3 load chart**: `LOAD_ORDER` replaced by `LOAD_GROUPS`. The two pumping keys form one "Water pumping" series,
  and `water_infrastructure` + `station_auxiliary` form "Treatment + aux". There are still 7 categorical
  slots, so the validated palette is unchanged.
- **P4 Water**: the distribution-pumping stat shows the water / irrigation split. A new full-width chart shows the
  two systems stacked. Runs from before DR-001 show only the total and are labelled as such.
- **F5 view**: reads `engine_pumping_power_w`, `delta_vs_engine` and `summary.engine_pumping_wh`, and falls back to
  the deprecated `simplified_*` names for older runs. The engine figure is labelled "Engine pumping (dynamic lift)";
  older runs keep "engine ledger (30 m surrogate)". The gap note appears only above a 5 % difference; post-DR-001
  SCN-001 is 56.5 vs 56.5 MWh (×1.00), so it is hidden. In a grid-outage hour (E1) the hour detail now says
  "pumped delivery limited" (reason `water_delivery_limited_by_pumping_power`) with 0 L/s and 0 kW, instead of
  `pumping_power_not_served`. "−0 kW" no longer appears.
- **Reasons**: labels for `water_delivery_limited_by_pumping_power`, hydraulic and AC verification reason codes.
- **Fixtures**: `steps.json` and `hydraulics.json` were regenerated from post-DR-001 runs on the isolated stack.
  `hydraulics-pre-dr001.json` keeps the old shape so the alias fallback is still tested. SCN-008 now takes
  **TRF003** out (scenario config), so the transformer expectations follow the config.
- **Checks**: `check-hydraulics.mjs` now asserts that the gap note is absent, that the "Engine pumping (dynamic
  lift)" label is present, and that SCN-010 hour 13 needs 0 W with the pumped-delivery note. It no longer expects
  "pumping power not served".

Tests: `tsc`, production build and web image pass; web unit tests 16/16 (new: plant 11 kV and feeder flows include
the pumping loads, the water + irrigation split sums to `distribution_pumping_w`, alias fallback); stock visual
check 12/0; frontend check with all three extras 18 screenshots / 0 issues; acceptance 13/13 (with reset).

## F4 — Backend intelligence in the UI (2026-12-22)

Surfaces Codex's merged B1–B3a features using only existing API responses (no backend changes).

- **AC load-flow verification, P3 Electrical** (`src/components/AcVerification.tsx`, `src/lib/acflow.ts`): for runs created
  with `ac_load_flow`, run summary (`summary.electrical_ac`: hours solved/de-energised, hours with violations/warnings,
  voltage range, max line/transformer loading, AC vs simplified losses) and the selected hour from `step.ac`: every bus
  voltage against the 0.95–1.05 pu band, every line/transformer loading against 80 %/100 %, violations and warnings,
  PCC AC versus simplified with the engine's reported delta, reactive power. Charts: voltage envelope, highest
  branch loading, AC vs simplified losses (de-energised hours are gaps, not zero). Limits and element names are read at
  build time from `data/synthetic/case.json` and `data/synthetic/config/electrical_network.json` (read-only; the files
  the engine uses). Runs without AC get a "Re-run with AC verification" button (same request + `ac_load_flow`, a new
  simulation run); the New run form has an AC checkbox. Labelled "provisional network parameters".
- **24-hour look-ahead, Operations** (`src/components/ForecastPanel.tsx`, `src/lib/forecast.ts`): `POST
  /api/runs/:id/forecast` at the selected hour (needs ≥ 24 completed hours; guidance and jump link otherwise) with an
  objective selector. Shows the engine-ranked mode (requires human approval, not executable), all candidate modes with
  validation status, shortfall, unserved, spill, exchange, pump energy and end storage, ranked exactly like the engine
  (lexicographic `ranking_key`, ties share a rank, rejected modes last), forecast storage/power/water charts and the
  forecast's limitations, solvers, residuals and hashes. Not persisted; marked synthetic, no accuracy claim.
- **Central AI**: each answer is badged *deterministic rules*, *LLM explanation* (with an "unverified interpretation"
  note) or *rules · LLM fallback* (from `llm_used`, `generated_by`, provenance and the fallback limitation);
  `get_forecast` is no longer shown as planned; forecast example question; history shows rules/LLM per answer.

Tests (2026-12-22, re-run after merging `main` @ c10c5af incl. B3b WNTR; API 18/18, intelligence 155 passed, acceptance 13/13): `tsc`, production build and web Docker image build pass; web
unit tests 12/12 (new: AC limits/elements match the engine record and de-energised hours are gaps; forecast ranking
reproduces the engine choice with ties and rejected modes; assistant authorship); stock visual check 12/0;
`check-frontend.mjs` with `FE_EXTRA=/fe/check-twins.mjs,/fe/check-intelligence.mjs` 15 screenshots / 0 issues
(`check-intelligence.mjs`: AC re-run and tables on P3, forecast guidance + ranking on Operations, authorship badge).

Screenshots: [AC summary](frontend/screenshots/f4-ac-verification.png) · [AC hour detail](frontend/screenshots/f4-ac-hour-detail.png) ·
[forecast](frontend/screenshots/f4-forecast.png) · [assistant authorship](frontend/screenshots/f4-assistant.png)

## GIS verification overlay (2026-12-22, branch feature/gis-verification-overlay)

Shows the stored AC load-flow (B3a) and WNTR hydraulic (B3b) results on the Overview map. It uses only existing step
data and configuration, needs no API change and changes nothing.

- **Control:** Layers → "Verification overlay": Off / AC loading + voltage / Hydraulic pressure + lift. An option is
  disabled, with its reason, when the run has no result of that kind (re-run with verification from P3 or P4).
- **Mapping** (`lib/verificationOverlay.ts`, pure and unit-tested):
  - AC: buses `BUS001`, `BUS002` and `GRD001` by voltage against 0.95–1.05 pu; transformers `TRF001`–`TRF003` by
    loading, and `TRF001` loading also colours its registry links; lines `BUS002-GRD001` and `BUS002-TRF00x` on the
    matching registry links (internal `TRF00x_HV` terminals map to the transformer). Warning at 80 %, limit at
    100 % (`case.json`).
  - Hydraulic: the 5 service zones by pressure against 15–40 m (idle zones grey); the 12 pumped mains on their
    registry links (`RES002→WTP001/ITP001/AZN00x`, `WTP001→SRV001–4`, `ITP001→SRV005`) by velocity against
    2 m/s, labelled with the lift and power needed. A reported violation or warning on an element overrides its band.
  - Out of service, de-energised (grid outage) or no flow are shown grey as "not checked / idle", never green.
- **Display:**
  - Bands use the status colours with words and icons (✓ ! ✕ –), never colour alone.
  - Unchecked elements fade, and switching the overlay on zooms to the checked elements.
  - Only warnings and violations get map labels. A "Checked at this hour" list (worst first, clickable to select
    the asset) and the hover tooltip give every value.
  - A chip states the solver, that the network parameters are provisional, and that the check is read-only.
- **Check:** `tools/frontend-stack/check-overlay.mjs` creates (or reuses) an AC-verified SCN-008 water-priority
  run and a hydraulic-verified SCN-001 hybrid run through the API. It checks the chip, legend and disabled
  options, and that switching off removes the overlay.

Tests: `tsc` and production build pass; web unit tests 18/18 (new: AC mapping including overload, out-of-service
and de-energised cases; hydraulic mapping of all 12 mains to registry links, the outage hour and violation
override); frontend check with twins, intelligence, hydraulics and overlay: 20 screenshots, 0 issues.

Screenshots: [AC overlay, SCN-008 hour 10 (TRF002 105 % violation, TRF003 out)](frontend/screenshots/overlay-ac.png) ·
[hydraulic overlay, SCN-001 hour 15](frontend/screenshots/overlay-hydraulic.png)

Note: at SCN-008 hour 10 the AC result puts TRF002 at 105 %, while the dispatch ledger caps it at its continuous
limit (100 %). This is the same AC versus simplified difference already raised as R8; the overlay shows the AC value
as computed.

, branch feature/frontend-performance)

Frontend only; no dependency, API or config changes.

- **Code splitting.** Each of the seven screens is a lazy chunk, preloaded on hover or focus of its nav button.
  Cesium (`GisMap`) is its own chunk; its download starts when the Overview module loads, in parallel with the asset
  registry request. The main bundle went from 5.78 MB (one file) to 304 KB (94 KB gzip). Charts are 524 KB, the
  map 4.3 MB and the twins 920 KB, each loaded only when needed.
- **Modular ECharts** (`echarts/core` plus line, bar, grid, tooltip, legend, markLine, axisPointer and the canvas
  renderer) instead of the full `echarts` package.
- **Render loops follow visibility** (`lib/visibility.ts`). The Cesium default render loop stops when the map is off
  screen or the tab is hidden. The R3F twins use `frameloop` `never` off screen (`data-frameloop` exposes it).
- **Reduced motion** (`prefers-reduced-motion`). Map flow pulses stand still and Cesium renders on demand; twins use
  `frameloop="demand"`, so orbiting and state changes still redraw. The CSS alarm pulse was already disabled.

Measured with `tools/frontend-stack/perf-measure.mjs`: production build via `vite preview`, headless Chromium with
software WebGL, so CPU is main-thread task time and only relative. Both builds were measured with the same script.

| Metric | Baseline (main @ e1353e4) | After |
|---|---|---|
| JS before first screen | 1597 KB, 1 file | 1403 KB, 11 files, Cesium included (shell needs ≈ 94 KB gzip) |
| App shell ready (API ready shown) | 1.0–1.7 s | 0.4–0.6 s |
| Map canvas ready | 2.2–4.4 s | 2.4–2.7 s |
| CPU, Overview with map visible | 73–83 ms/s | 77 ms/s |
| CPU, map scrolled fully out of view | 210 ms/s | 0 ms/s |
| CPU, P1 twin scrolled fully out of view | 964 ms/s | 7 ms/s |
| CPU, P1 twin visible | 103–118 ms/s | 97–99 ms/s |

The first baseline run's "offscreen" values (69 and 111 ms/s) were not valid: the views were still 41 % and 6 %
visible at the 1000 px viewport. The script now records the visible fraction and uses a 560 px viewport for those
phases. Visible-view cost is unchanged by design; the map and twins still animate while they are seen.



Never touches the main development stack (`hydrogrid_ai`, ports 3001/5173) or the backend agent's stack.

```powershell
# backend services: project hydrogrid-frontend, ports 23001 api / 25173 web / 25440 db / 28000 / 29000-29001 / 21883
docker compose -p hydrogrid-frontend --env-file .env -f docker-compose.yml -f tools/frontend-stack/compose.override.yaml up -d --build --wait
curl -X POST http://127.0.0.1:23001/api/demo/seed -H "content-type: application/json" -d "{}"
curl -X POST http://127.0.0.1:23001/api/inspection/sync
# web dev server (loopback only)
cd apps/web; $env:VITE_API_URL="http://localhost:23001"; npx vite --port 25174 --strictPort
# visual check under its own compose project
docker compose -p hydrogrid-fe-visual -f tools/visual-check/compose.yaml run --rm --build -e WEB_PORT=25174 -e API_PORT=23001 browser
# frontend-specific checks (map views, playback; equipment twins from F3), same image
docker compose -p hydrogrid-fe-visual -f tools/visual-check/compose.yaml run --rm -v "${PWD}/tools/frontend-stack:/fe:ro" -e WEB_PORT=25174 -e API_PORT=23001 browser node /fe/check-frontend.mjs
# add the equipment-twin pass
#   ... -e FE_EXTRA=/fe/check-twins.mjs ... node /fe/check-frontend.mjs
```

`.env` is local and git-ignored (copied from `.env.example` with local-only passwords).

## F6 — Central AI conversation, R1 terrain, R5/R9 run flags (2026-12-22)

- **Central AI** (`screens/CentralAI.tsx`): new default "Conversation" tab on `POST /api/assistant/ask`, with the
  classic run assessment kept as a second tab. One `conversation_id` per browser (localStorage), restored with
  `GET /api/assistant/conversations/:id`; "New conversation" starts clean. Context on every question: selected
  run, hour, asset and phase; optional "as of hour" toggle (`as_of_step`). Statements carry kind badges
  (`lib/centralAssistant.ts`); answer refs `[S1]`/`(H1)` link to statements; evidence (E#) and documents (D#)
  with status and revision; missing evidence and limitations shown. Header badge from `/api/ready` `assistant`
  (LLM model or rules only). Knowledge search panel on `GET /api/knowledge/search` with status and phase
  filters, superseded documents marked. No execute or apply control.
- **R1 terrain** (`lib/terrain.ts`, `GisMap`): 3D view renders the synthetic DEM through Cesium
  `CustomHeightmapTerrainProvider` (bilinear sampling of the 161×161 WGS84 grid), with the same base (400 m) and
  exaggeration as the asset relief, so assets sit on the surface. 2D stays flat. No ion, imagery or network tiles.
- **R5/R9**: run selector labels verified runs `· AC` / `· hydraulic`.
- **Run export**: every screen header has "Hourly CSV" and "KPIs CSV" (`lib/exportRun.ts`). Files carry a synthetic-case
  header, SI units and the run ID; hidden ground truth (`active_events`, leak volumes) and nested AC/hydraulic detail
  are left out; formula-like text is neutralised for spreadsheets.
- Tests: `lib/terrain.test.ts`, `lib/centralAssistant.test.ts`, `lib/exportRun.test.ts` (node:test, 25 web tests pass;
  heavy suites pending, see HEAVY_TESTS.md). The Cesium provider lives in `lib/terrainProvider.ts` so tests stay Cesium-free.
- Not done: weak follow-up reference resolution in the assistant ("that" across turns) is a backend item.

## Ask Central AI deep links and printable run report (2026-12-22)

- **Ask Central AI**: the asset panel ("Ask Central AI about this asset") and each alarm row ("Ask AI") hand a
  question to Central AI (`store.askAi`); the conversation asks it once with the selected run, hour and asset as
  context. Questions are templates; nothing is actuated.
- **Run report**: "Report" in every screen header opens a self-contained one-page HTML report in a new tab (print
  to PDF): KPIs with SI-derived units, conservation residuals, service hours, detection scores, detector alarms,
  limitations, synthetic banner. All text is HTML-escaped (`lib/runReport.ts`, tested).
- Tests: 27 web node:test pass; type-check clean.

## API requirements for Codex (backend)

| # | Need | Why | Priority |
|---|---|---|---|
| R1 | Read-only endpoint for the generated M1 terrain (DEM, 100 m, EPSG:32643 + vertical datum note), e.g. `GET /api/geography/terrain` returning a heightmap (grid + extent + CRS) or Cesium quantized-mesh/heightmap tiles | F2 "visualize the existing generated terrain": the DEM is produced by the intelligence generator into `data/generated/` and is not served by the API today; the web app must not fabricate terrain | high |
| R2 | Read-only catchment/subcatchment and river/stream geometries from the M1 generation if they exist beyond the registry polygons | Hydrology context layer on the map | medium |
| R5 | Add `ac_load_flow` (or `request`) to `GET /api/runs` list items | The run selector cannot tell AC-verified runs from simplified runs with the same scenario/mode/start | low |
| R6 | Expose whether an LLM provider is configured (e.g. `llm: {provider, enabled}` on `/api/ready`, no secrets) | Central AI can only show authorship after an answer; the header cannot say whether LLM summaries are possible | low |
| R7 | Deterministic assistant limitations say "not an AC load flow" even for AC-verified runs | Text is wrong for runs with `summary.electrical_ac`; should cite the AC result or its absence | low |
| R8 | Please confirm `main_transformer_loading_fraction` definition: SCN-004 grid priority hour 13 reports 13.5 % while the AC result for TRF001 is 39 % (≈ 11.7 MW hydro through a 30 MVA unit) | The simplified field may under-report main transformer loading; UI shows both side by side | medium |
| R9 | Add `hydraulic_network` to `GET /api/runs` list items (same as R5 for AC) | The run selector cannot tell hydraulics-verified runs apart | low |
| R3 | Rated capacities in a machine-readable form on `/api/assets` design parameters (already partly present) for hydro units, FPV blocks, pumps, transformers and PCC limits | Let the UI derive capacity bars/3D scales from the registry instead of constants | low |

## Integration notes

- Dependencies: `three`, `@react-three/fiber` and `@react-three/drei` were already declared in `apps/web/package.json`.
  **R4 resolved (approved 2026-12-22)**: `"@types/three": "0.187.0"` added as an `apps/web` devDependency; the
  `pnpm-lock.yaml` change is three lines in the `apps/web` importer (the package was already locked transitively), and
  `pnpm install --frozen-lockfile` passes. The temporary `tsconfig.json` `paths` bridge was removed. Integration note:
  rebuild the web image / reinstall after merging so `node_modules` picks up the declared package.
- `tools/frontend-stack/compose.override.yaml` is new and only used by the frontend agent; it adds the dev-server origin
  (`:25174`) to `CORS_ORIGINS` through compose environment, not through API code.
- The visual-check and acceptance selectors were preserved (button names via `aria-label`, `select[aria-label="Simulation run"]`,
  `input[aria-label="Simulation hour"]`, "Saved comparisons", tab roles, "API ready", single-line text "Main TRF 30 MVA").

## Tanks on the map and forecast schedule (2026-12-22)

- **Service tanks on the GIS map**: SRV001–005 fill opacity follows the DR-002 level of their aggregate (municipal or
  industrial); the label reads "Tank n %" or "Supplying from tank n %" and the asset alerts when release reaches the reserve.
- **Hourly mode schedule** (Operations forecast panel): 24 cells, one per forecast hour, coloured *and* labelled by mode;
  hours that differ from the base fixed mode are outlined. Totals, "requires human approval" and "not executable" badges.
  Hidden when the backend sends no `schedule` (e.g. manual forecasts).

## What-if events in the new-run form (2026-12-22)

- **New run → What-if events**: add up to six events on top of the chosen scenario (turbine/return-pump trip, grid
  outage, distribution transformer outage, MZN001 leak with rate). Type, asset, start hour, duration and leak rate are
  edited inline; problems the engine would reject (outside the run, wrong asset, overlap with another or the scenario's
  own event, leak rate) are listed and block submit. Rules live in `lib/customEvents.ts` (node:test covered).
- The run selector shows "+n what-if"; "Rerun with verification" keeps the custom events.

## Run versus run (2026-12-22)

- **Operations → Run versus run**: pick any two persisted runs (B defaults to the selected run, A to the same scenario
  and window without what-if events). KPI table with Δ (B − A), a badge for same / different forcing window, the request
  differences (scenario, mode, manual fraction, what-if count, start, duration) and, for the same window, hourly
  overlays of upper storage, water shortfall and unserved electricity. Client-side from persisted KPIs and steps.
- KPI rows moved to `lib/kpiRows.ts` (shared with the mode comparison); `lib/runDiff.ts` is node:test covered.

## Project Studio screens (2026-12-23, on `main`)

The screens are in `screens/ProjectStudio.tsx`, lazily loaded as one chunk. Specifications:
[03-project-architecture](specifications/project-studio/03-project-architecture.md).

- **Navigation.** A new "Project Studio" group with five screens:
  - **Projects**: list, create, duplicate, archive or restore.
  - **Data Workspace**: template downloads, drag-and-drop upload with progress, catalogue table with preview and remove,
    file history.
  - **Data Validation**: six layer tiles, required assumptions with value and justification and approve-selected,
    findings filtered by layer, approved assumptions with revoke, freeze.
  - **Twin Configuration**: versions, summary, scenarios, configuration excerpt, slot → project ID map.
  - **Simulation Jobs**: submit, list with cancel and re-run, detail with logs and links to the run or comparison. Job
    statuses are `queued`, `running`, `completed`, `failed` and `cancelled`.
- **Header.**
  - `ProjectSelector` (project and version) and a `ScopeCaption` subtitle replace the fixed "HG-001" caption.
  - Operational screens are wrapped in `NeedsVersion` when the project has no frozen version.
- **State (`store.ts`).**
  - `projectId` and `versionId` are persisted in `localStorage` (`hydrogrid.scope`).
  - `setScope` clears the run, step, asset, comparison and pending AI question, and stops playback.
- **Queries (`api.ts`).**
  - Scenarios, assets and the registry graph read `/api/versions/:id/*` for non-built-in versions.
  - Runs, comparisons, uploads, knowledge search and assistant requests carry `project_id`.
  - Terrain is requested only for built-in HG-001.
  - New runs and comparisons on project versions are submitted as jobs, and the UI waits for the result.
- **Components.**
  - The asset panel shows the project asset ID with the engine slot code beside it.
  - The single-line diagram no longer shows HG-001 ratings in its labels (FPV, main transformer, generators,
    distribution transformers).
- **Tests.** Not run: no web unit tests were added and the visual check was not re-run. A browser walk-through is
  deferred (HEAVY_TESTS PS-H6).

## Project Studio follow-ups (2026-12-23)

- **Twin Configuration → Versions.** Each version row has **Report** (opens a printable HTML report in a new tab; print
  or save it as PDF) and **CSV** (run KPIs). Both are fetched with the session token.
- **Central AI.** The conversation history is kept per project, and the subtitle shows the project asset ID.
- **Unit-count-aware views.** The single-line diagram, hydro/pumping twin panels and Asset panel render 1–4 turbines and
  return pumps from the step arrays.

## UI upgrade U0–U11 (2026-12-23, on `main`)

Full record: [ui-upgrade/PROGRESS.md](ui-upgrade/PROGRESS.md) and [ui-upgrade/MILESTONE_REPORT.md](ui-upgrade/MILESTONE_REPORT.md).
Pending heavy tests: UI-T1…UI-T20 in [HEAVY_TESTS.md](HEAVY_TESTS.md).

- **Selector change.** The hour control is now `[role="slider"][aria-label="Simulation hour"]` and nav buttons carry
  their full screen labels. `tools/visual-check/check.mjs` and `tools/frontend-stack/*.mjs` were updated to match;
  they have not been re-run yet (UI-T20).
- **New screens:** Asset Explorer (`screens/AssetExplorer.tsx`); phase workspaces on P1–P4; Operations tabs (Simulation
  lab / Look-ahead forecast / Demo, data and admin); presentation overlay.
- **Audio:** typed event interface and a disabled settings panel only; no playback (A0–A7 not authorised). *Superseded on
  2026-12-23: Intelligent Audio A0–A7 implemented (see the section below and docs/AUDIO_GUIDE.md).*

## Intelligent Audio A0–A7 (2026-12-23)

Implemented on `main` from the owner-approved master prompt. See [AUDIO_GUIDE.md](AUDIO_GUIDE.md) and the
[specification](specifications/INTELLIGENT_AUDIO_SPECIFICATION.md).

- **A0, contract:**
  - The step origin and playback session are in the store.
  - The bus is extended with alarm ids, escalation, recovery, snapshots, jobs, project actions, speech stop,
    presentation exit and session end.
  - The bus has a reactive availability hook.
- **A1, engine and controls:**
  - A single lazy AudioContext, category buses, ducking, a limiter, profiles and validated preferences
    (`hydrogrid.audio`).
  - The header popover, Settings → Audio, the M shortcut and a palette command.
- **A2, alarms:**
  - Detection-only, once per session, coalesced skips, escalation, evidence-based recovery, bounded critical repeat
    and ducking.
  - Acknowledgement is taken only after API success.
- **A3 and A4, ambience and equipment:**
  - Rain bands, river, spill, reservoir, turbines, penstock, inverter, transformers, return and distribution pumps,
    delivery water and tank release (DR-001 and DR-002 respected).
  - Job and Project Studio notifications.
- **A5, voice:**
  - Local-first Web Speech with consent for network voices.
  - Announcement templates, Central AI read-aloud (stop, pause, resume), the orb speaking state and presentation
    narration.
- **A6, spatial:**
  - A Cesium camera adapter in ECEF metres; R3F probes for the twins and the site block, with owner priority.
  - The Asset Explorer audition.
- **A7, tests and docs:**
  - 12 pure unit tests (`src/lib/audio/audio.test.ts`).
  - An 11-point real-browser smoke test (scratch script): muted load with no context, one context after the gesture,
    seek silent, loops while playing, the leak alarm once at the detection hour, pause and M stop everything, no
    console errors.
  - The heavy audio tests are listed in HEAVY_TESTS (AUD-T1…T8).
