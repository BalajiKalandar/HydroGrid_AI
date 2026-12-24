# Frontend guide (apps/web)

Written 2026-12-22 for whoever continues frontend work on `main`, human or AI. From here on frontend and backend are
developed in one working directory. Read this with `AGENTS.md`, `docs/architecture.md`, `docs/BACKEND_API.md` (API
contract and frontend actions) and `docs/HANDOVER.md` (Docker stack). `docs/FRONTEND_PROGRESS.md` records how each
milestone (F1–F5, DR-001 follow-ups, performance, GIS overlay) was built and tested; this guide is how to work on it now.

## 1. What the web app is

Vite 6 + React 19 + TypeScript, Tailwind v4 tokens, zustand for shared selection, TanStack Query for API data, ECharts
(modular) for charts, CesiumJS for the GIS map, three / @react-three/fiber / drei for equipment twins. It reads the API
only; it never computes engineering values of its own and never actuates anything.

| Path | What it holds |
|---|---|
| `src/main.tsx` | Shell: header, nav, the seven lazy screens, timeline. Screens load on first visit and preload on nav hover. |
| `src/store.ts` | Shared state: screen, run, hour (`step`, 0-based), selected asset, playback, comparison, nav. |
| `src/api.ts` | All API hooks (`useRuns`, `useSteps`, `useForecast`, …). `VITE_API_URL` is the base. |
| `src/screens/` | Overview, Watershed (P1), Generation (P2), Electrical (P3), Water (P4), Operations, CentralAI; `common.tsx` has `useRunData`. |
| `src/components/` | `GisMap` (Cesium), `Chart` (`TimeChart`), `SingleLine`, `AcVerification`, `HydraulicVerification`, `ForecastPanel`, `RunBar`, `AssetPanel`, `twins/` (R3F scenes), `ui.tsx` (Card, Stat, Status, Badge). |
| `src/lib/` | Pure, unit-tested logic: series, palette, reasons, network flows, single-line state, AC (`acflow`), hydraulics, forecast ranking, assistant authorship, verification overlay, twins state, visibility hooks. |
| `src/lib/fixtures/` | Real API responses used by unit tests (see 5). |
| `tools/frontend-stack/` | Browser checks (`check-frontend.mjs` + extensions), perf measurement, the isolated-stack override. |
| `tools/visual-check/` | Stock headless-browser check of all screens (also the image the frontend checks run in). |

Rule of thumb: logic goes in `src/lib/*.ts` with a test in `src/lib/ui.test.ts`; components only lay it out.
(`node --test` cannot import `.tsx`, so anything tested must live in a `.ts` file.)

## 2. Run it

**Docker stack (default).** `docker compose up -d --build` serves web on `http://127.0.0.1:5173` and the API on
`:3001` (see `docs/HANDOVER.md`). Source is copied into images, so rebuild after changes:
`docker compose up -d --build web` (and `api` / `intelligence` after backend changes).

**Fast UI loop.** Stop the web container (`docker compose stop web`) and run Vite with hot reload against the running
API on the same port:
```powershell
cd apps/web
$env:VITE_API_URL='http://localhost:3001'; npx vite --port 5173 --strictPort
```
The API's `CORS_ORIGINS` allows only `:5173` by default; to use another port, add it through compose environment,
not in code.

**Watch out:** Vite reads `.env` from the repository root (`envDir: '../..'`). A build or dev server without an explicit
`VITE_API_URL` points at whatever the root `.env` says.

**Isolated stack (optional).** `tools/frontend-stack/compose.override.yaml` runs a second copy of the stack under project
`hydrogrid-frontend` on shifted ports (web 25173, API 23001, DB 25440, intelligence 28000) with a dev server on 25174.
Useful to try something without touching your data; not needed when one person works on `main`. Remove it with
`docker compose -p hydrogrid-frontend -f docker-compose.yml -f tools/frontend-stack/compose.override.yaml down -v`.

## 3. Verify before every commit

```powershell
cd apps/web
npx tsc --noEmit
node --test src/lib/ui.test.ts          # = pnpm --filter @hydrogrid/web test
npx vite build                          # production build (main chunk ≈ 425 kB / 130 kB gz after the UI upgrade; keep new heavy code lazy)
```
Then, with the stack running (rebuild the web container or run the dev server on 5173) and demo data prepared (Operations → Prepare demo):
```powershell
# all seven screens, console/page/request errors, Cesium draws
docker compose -f tools/visual-check/compose.yaml run --rm --build browser
# frontend extensions (map, twins, AC, forecast, assistant, hydraulics, overlay)
docker compose -p hydrogrid-fe-visual -f tools/visual-check/compose.yaml run --rm `
  -v "${PWD}/tools/frontend-stack:/fe:ro" -e WEB_PORT=5173 -e API_PORT=3001 `
  -e FE_EXTRA=/fe/check-twins.mjs,/fe/check-intelligence.mjs,/fe/check-hydraulics.mjs,/fe/check-overlay.mjs `
  browser node /fe/check-frontend.mjs
# acceptance A1–A11, S1–S2 (ALLOW_RESET=true deletes all runs)
docker compose -f tools/acceptance/compose.yaml run --rm acceptance
```
In Git Bash prefix Docker commands with `MSYS_NO_PATHCONV=1` and use `$(pwd -W)` for the volume path. Screenshots
and `fe-report.json` land in `tools/visual-check/output/` (git-ignored); copy the ones worth keeping to
`docs/frontend/screenshots/`. Look at the screenshots: the checks catch errors, not overlapping labels.

Notes on the checks:
- Some extensions create simulation runs through the API (deterministic run IDs, so re-runs reuse them) and some
  click "Re-run with … verification". An acceptance run with reset deletes those runs; the next check recreates them.
- The run list is fetched once per page load: a check that creates runs must reload before selecting them.
- `perf-measure.mjs` measures a production build served by `vite preview` (`LABEL=…`); compare builds only with each
  other (software WebGL, CPU numbers are relative).

## 4. Rules that are easy to break

- **No fabricated values.** Every number on screen comes from the API or read-only from `data/synthetic` config
  (imported with `import x from '…json' with { type: 'json' }`). Missing data shows as a gap or "not available",
  never as zero. Synthetic data is labelled as such.
- **Never offer an actuation control.** Recommendations (forecast, assistant) are text marked as needing human
  approval. No "apply", "execute" or "send to plant" buttons.
- **Status is never colour alone.** Use `Status` / words / icons with `STATUS` colours (`lib/palette.ts`); `STATUS`
  colours are reserved for state, not for series.
- **Charts.** Categorical colours come from the validated `SLOT` order in `lib/palette.ts` (max 7 per chart; fold
  extras into a group). One y-axis per panel: a second measure uses `axis: 1` (stacked panel), never a dual axis.
  Every chart has the table toggle. New palettes must pass the dataviz palette validator against surface `#111b26`.
- **Selectors the checks rely on:** `select[aria-label="Simulation run"]`, `[role="slider"][aria-label="Simulation hour"]` (the U1 timeline;
  Home = hour 1, ArrowRight = next hour), nav buttons named by their full screen label ("Watershed and Reservoir",
  "Hybrid Power Generation", "Electrical Transmission", "Water Distribution and Pumped Storage", "Operations and
  Simulation", "Central AI", "Asset Explorer"), `[data-api-ready="true"]` (header API status), "Main transformer" (single-line box), table `aria-label`s, `data-*` hooks
  (`data-ac-hour`, `data-hyd-hour`, `data-hyd-total-w`, `data-twin`, `data-frameloop`, `data-overlay`, …). Rename them
  only together with the checks.
- **Engine field names change by decision, not silently.** DR-001 renamed `simplified_*` to `engine_*` and added
  `water_distribution_pumping` / `irrigation_pumping` loads; the UI reads new names with fallbacks for old runs
  (`lib/hydraulics.ts`). When `docs/BACKEND_API.md` lists "Action for the frontend", do it in the same change.
- **Plant 11 kV loads** are listed once in `PLANT_11KV` (`lib/singleLine.ts`); network flows and the single-line
  diagram derive from it. Add a new plant-side load there.
- **Performance:** keep heavy libraries behind `lazy()` (Cesium in `GisMap`, three in `EquipmentTwin`); import ECharts
  parts in `components/Chart.tsx` only (`echarts.use([...])` when adding a chart type). WebGL views pause off screen
  via `lib/visibility.ts` and respect `prefers-reduced-motion`.
- **Twin water preview.** The dam and floating-solar twins have a water preview panel (`[data-water-preview]`):
  upper-reservoir level Live / High / Low, spillways Live / Spill (dam) and an illustrative sea state Calm / Moderate /
  Rough (solar; the twin has no wind series). Live draws the run hour (storage ÷ registry capacity, `upper_spill_m3`,
  `lower_spill_m3`). Any other setting is a visual preview: the panel and the scene labels say "visual only" and show
  the engine value beside it; it never changes the run, the panels or the KPIs. Floats follow the rendered water
  surface through `waveAt()` (same function as the `Water` shader). Spillway 1 discharges to the lower reservoir;
  Spillway 2 (on the lower dam) discharges downstream out of the system.
- **GIS project view.** The highlighted target button (`data-project-view`) flies to the 3D working view: a tight
  oblique framing of the engineering assets (`PROJECT_VIEW` in `GisMap.tsx`), switching from 2D first. The bookmark
  button (`data-save-view`, 3D only) stores the current camera per project in `localStorage`
  (`hydrogrid.gis.projectView.<projectId>`); the confirmation offers Reset. To keep tile loading light, the 3D camera
  is clamped between 250 m and max(25 km, 8 × the project radius). Low quality requests coarser tiles
  (`maximumScreenSpaceError` 4), and the tile cache holds 400 tiles (150 on Low). Switching 2D/3D no longer re-flies to
  the selected asset; only a new selection does. From 2D, one click is enough: the scene-mode effect flies the pending
  project view after `morphTo3D`, so the default fit no longer overrides it. A `ResizeObserver` resizes the Cesium
  canvas whenever its container changes (maximise, fullscreen, side panels), because the render loop is
  request-driven and would otherwise keep the old width.
- **Map basemaps (U4 policy).** The default is local and offline: the project's engineering terrain and the Natural
  Earth II imagery bundled with CesiumJS. External providers (Esri imagery, hybrid, topographic, streets, terrain and gray canvases; EOX s2cloudless; OpenTopoMap; OSM; CARTO Dark Matter, Positron and Voyager) are
  opt-in: the user must accept a consent notice first, they are disabled in Offline mode, and each shows its own
  attribution. Cesium ion layers (Cesium's default Bing, Sentinel-2, Blue Marble and Earth at night imagery) appear only when `VITE_CESIUM_ION_TOKEN` is set. The gallery groups providers as Local, Esri, Open data and Cesium ion. The demo geography is fictional, so
  any real imagery is labelled as context, not as the site. Licences: `docs/ui-upgrade/ASSET_LICENCES.md`.
- **UI upgrade components (U0–U10).** `components/PhaseStage.tsx` (phase workspaces: Analytical / Site block /
  Geographic), `PhaseViz.tsx` (reservoir sections, water balance, generation path, power flow, loading gauge),
  `LabViz.tsx` (KPI deltas, mode heatmap, balance check), `StudioViz.tsx` (project thumbnails, lifecycle stepper),
  `AiOrb.tsx`, `AssetViewer.tsx` (lazy three viewer for `screens/AssetExplorer.tsx`), `Presentation.tsx` (chapters over
  real runs), `GLBoundary.tsx` (WebGL fallback), `FpsMeter.tsx`. Geometry in site blocks and the asset viewer is
  illustrative and labelled as such; values always come from the selected run.
- **Visual identity (U12).** Graphite surfaces with an indigo signal accent (`--color-accent`); blue stays for water and
  amber for energy, never for chrome. 3D terrain is a pale "survey model" (contours every round number of metres,
  graphite cut faces, indigo cut line, 1 km floor grid); sections are drawing-office style (hatching, ▽ level, dashed
  limits). The intro tells the closed water–energy loop, not a globe fly-in. Keep new screens in this language rather
  than copying third-party demos.
- **Site block landscape and project view.** The terrain uses an illustrative natural palette (green relief, rock on
  steep slopes, soil strata on the cut faces). `components/SiteFlora.tsx` adds deterministic, instanced dressing:
  Indian tree species (mango, banyan, neem, teak, coconut palms by the water), shrubs, crop-field plots on flat low
  ground and boulders on steep ground, kept clear of every asset. It is on by default (tree button toggles it) and is
  decorative, not land-cover data. The target button (`[data-siteblock] [data-project-view]`) flies the camera to an
  oblique framing of all facilities and reservoirs.
- **Intro (3D story).**
  - `components/Intro.tsx` shows a title card ("Begin with sound" / "Begin silently"; it begins silently after 8 s),
    then the 3D story in `components/intro/IntroWorld.tsx` (lazy chunk): clouds → rain on the catchment → runoff to
    the upper reservoir → hydro and floating solar → substation → municipal, industrial and agricultural supply →
    return pumping → overview.
  - The storyboard, camera keys and shared animation levels are in `lib/introStory.ts` (tested). The diorama is
    illustrative and not to scale; the counts shown (subcatchments, units, PV blocks, pumps) come from the registry.
  - The first visit always plays it. Afterwards **Settings → Introduction → Play the 3D intro on every reload**
    (`prefs.introEveryLoad`, off by default) decides; *Replay intro now* is always available.
  - Reduced motion, no WebGL or a render error falls back to the 2D loop (`components/IntroLoop.tsx`).
  - `?introSpeed=<0.5–3>` in the URL plays the 3D story faster or slower (default 1). It is meant for recorded
    demos; the soundtrack keeps its own timing.
  - Hooks: `[data-intro="3d"]`, `[data-intro-chapter]`, `[data-intro-card]`, `[aria-label="Intro chapters"]`,
    `[data-setting="intro-every-load"]`.
- **Intelligent Audio (A0–A7).** The rules are in [AUDIO_GUIDE.md](AUDIO_GUIDE.md) and the
  [specification](specifications/INTELLIGENT_AUDIO_SPECIFICATION.md).
  - Producers emit typed events through `lib/audioEvents.ts`; `lib/audioBridge.ts` feeds the single engine in
    `lib/audio/manager.ts`.
  - Audio is muted on every load until an explicit gesture (header speaker, Settings → Audio or **M**).
  - Notify only on confirmed results.
  - Only timeline playback (`setStep(n, 'playback')`) may sound alarms; use `'replay'` for explicit restarts.
  - Selector: the header button carries `data-audio-status`.
  - (Superseded: until 2026-12-23 audio was an interface only with disabled controls.)

## 5. Common tasks

- **New step field:** it arrives typed through `@hydrogrid/contracts` (`v1.SimulationStep`). Add a series in
  `lib/series.ts`, a label in `lib/reasons.ts` for new reason codes, and a test using a fixture.
- **Refresh fixtures** after an engine change: create the run through `POST /api/runs`, take the hour you need from
  `GET /api/runs/:id/steps`, and save it in `src/lib/fixtures/*.json` (keep an old-shape fixture when the UI must
  still read older runs). Fixtures are real responses; never hand-edit values.
- **New screen section:** a `Card` in the screen file; logic in `lib/`; a check step in an extension under
  `tools/frontend-stack/` when it is a key flow.
- **Map overlay band:** extend `lib/verificationOverlay.ts` (pure, tested); `GisMap` only paints `Overlay` marks.
- **Run selection in code or tests:** run IDs are deterministic for the same request; select by
  `simulation_run_id`, not by label (AC, hydraulic and plain runs can share a label until R5/R9).

## 6. Open work

**F6: Central AI on the new assistant (implemented 2026-12-22; see FRONTEND_PROGRESS "F6").** Spec: `docs/BACKEND_API.md`,
"B5–B7 central assistant", and ADR 0012. Plan:
- Chat on `POST /api/assistant/ask`, one `conversation_id` per panel, `context` = selected run, `step_index`, asset,
  phase on every question; restore with `GET /api/assistant/conversations/:id`. Keep the old `POST /api/assistant`
  flow working until the new one replaces it.
- Render `answer` and statements as plain text; badge each statement by `kind` (Approved doc · Simulated ·
  Calculated · Forecast · Detector · AI hypothesis muted · Needs approval); link `evidence_refs` to the evidence list
  and `citation_refs` to citations (`GET /api/knowledge/chunks/:id`); show `missing_evidence` and `limitations`;
  show `generated_by` / `llm_used` (rules only vs LLM-written, checked).
- "As of hour" toggle sending `as_of_step`; a knowledge search panel on `GET /api/knowledge/search` with phase, type
  and status filters, superseded documents marked.
- The first call after a deployment takes 30–40 s while the knowledge index builds: show it as a wait, not an error.
- No execute/apply control anywhere. LLM use depends on `LLM_API_KEY` in the ignored `.env` (empty today, so answers
  are deterministic); that is a configuration and data-sharing decision for the project owner.

**API requests still open** (detail in `docs/FRONTEND_PROGRESS.md`, "API requirements"):

| # | Need | Priority |
|---|---|---|
| R1 | ~~Terrain~~ done: `GET /api/geography/terrain`; 3D map shows the synthetic surface | — |
| R8 | ~~Confirm `main_transformer_loading_fraction`~~ done: now the 11→33 kV transfer | — |
| R2 | ~~Catchments~~ done: `GET /api/geography/catchments` (the registry already carried catchment polygons); rivers are not generated | — |
| R5, R9 | ~~Run flags~~ done: `ac_load_flow` / `hydraulic_network` on `GET /api/runs` items; run selector shows · AC / · hydraulic | — |
| R6 | ~~LLM status~~ done: `assistant` on `/api/ready` | — |
| R7 | ~~Limitation text~~ done: matches the run's verification | — |
| R3 | ~~Ratings~~ already present: see BACKEND_API "R3" | — |

Also visible in the UI and worth knowing: SCN-008 shows TRF002 above 100 % in the AC check while the dispatch ledger
caps it at the continuous limit (same question as R8).

- **Presentation Files (Project Studio).** `screens/PresentationFiles.tsx`, nav id `presentation`. Lists `/api/presentation`
  (poster, SRS, recorded demo, speaker script and other material in the git-ignored `demo_output/` folder): videos play
  inline, images preview, every file has View and Download. Read-only; add files by copying them into the folder.
- **Live wall (Presentation → Live wall).** `screens/LiveWall.tsx`: dam and hydropower, floating solar, pooling substation
  and Asset Explorer in a 2 × 2 grid sized to the screen, all on the shared run timeline. Global Play/Pause all, Restart,
  1×/2×/4×, Loop (restarts at hour 1) and Freeze/Resume all; per quadrant Freeze (pins that view, its alarms and side panel
  to its hour via the twin's `hour` prop) and Fullscreen (presses the view's own fullscreen). "Fullscreen wall" puts all
  four on the whole screen. Twins run `compact` there (3D only; their own fullscreen adds previews, panel and load strip).
  Twin and Asset Viewer fullscreen toggles now check their own element, so they nest inside the wall's fullscreen.
