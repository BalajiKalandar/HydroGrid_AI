# UI/UX upgrade: milestone log (U0–U11)

Testing policy during development:

- Run type checks and quick screenshot checks only.
- Log heavy and full suites in `docs/HEAVY_TESTS.md` under "UI upgrade", and run them once development is complete.

## U0: audit (done)

See `U0-audit.md`. It records the baseline `45f8f2b`, the tag `pre-ui-upgrade`, the before screenshots and the
creative direction.

## U1: design system and shell (done)

- **Tokens and themes** (`style.css`):
  - Three themes: cinematic dark (default), professional light and high-contrast control room.
  - A light-theme remap of pale status text shades.
  - Glass, edge, glow, skeleton and motion utilities.
  - The low and offline quality presets drop the backdrop blur.
- **Preferences** (`lib/preferences.ts`): theme, motion, quality, `introSeen`, basemap and external-tile consent.
  - They are persisted in localStorage.
  - They are mirrored on `<html>` as `data-theme`, `data-quality` and `.reduce-motion`.
- **Fonts:** Space Grotesk, Inter and JetBrains Mono, all self-hosted through `@fontsource-variable` under the SIL OFL.
- **Components** (`components/ui.tsx`):
  - Restyled: Card, Stat, Button, PageHeader and Empty, now on glass with the display font.
  - New: Skeleton, ErrorNote, Kbd, IconButton, Segmented and Drawer (focus management, Esc and backdrop close).
- **Charts:** chrome colours per theme (`CHROMES` in `lib/palette.ts`). Charts re-render when the theme changes.
- **Shell** (`components/Shell.tsx` and `main.tsx`):
  - Navigation follows the specification. It has a collapsible Project Studio group, phase alarm badges and a skip
    link.
  - Header context shows simulated time, API state and alarms now. The header also has an unacknowledged-alarms pill
    and tools for search, disabled audio, theme cycling, settings and fullscreen.
  - The Ctrl+K command palette covers screens, projects, scenarios (their latest run), assets, "hour N" and commands.
  - The settings and help drawer covers theme, motion, quality, external-tile consent, the audio notice, shortcuts and
    data-honesty notes.
  - Global keys: Space, ← → and Home/End move through the timeline.
  - Mobile has a bottom navigation bar.
- **Signature timeline** (`components/Timeline.tsx`):
  - Day and night are shaded from simulated irradiance.
  - Rainfall bars, detector-alarm spans coloured by severity, and injected-event markers.
  - Day labels, a hover tooltip and pointer scrubbing.
  - Shift+drag selects a range, and playback loops over it.
  - Speeds 0.5–8×, a keyboard slider (arrows and PgUp/PgDn), and a badge when a comparison is synced.
- **Not in U1:**
  - Forecast boundary. Runs contain only simulated steps, and forecasts are a separate overlay, which U6 adds to the
    timeline.
  - The cinematic intro (U4) and basemaps (U2).

## U2: advanced Cesium GIS (done)

- **Project and version terrain (priority):**
  - The parser (`pds/parse.py` `_display_grid`) resamples every uploaded DEM bilinearly onto an EPSG:4326 grid of at
    most 129×129 cells, with NoData as null.
  - The compiled bundle carries this grid as `display/terrain.json`. It is hashed in the manifest and never read by the
    engine.
  - `GET /api/versions/:id/terrain` returns one of three answers:
    - `builtin_synthetic`: HG-001's synthetic DEM;
    - `project_dem`: the version's own uploaded DEM;
    - `flat_fallback`: no grid, with an explicit reason ("no uploaded DEM", or "frozen before DEM display support",
      which means re-freeze).
  - HG-001 geometry is never borrowed. The project detail response omits the grid to keep payloads small.
- **Web:**
  - `useTerrain` is version-scoped.
  - The relief base is the DEM floor, or the floor of the registry elevations when there is no DEM. The hard-coded
    400 m is gone.
  - 3D terrain comes from the version DEM.
  - In 2D and as an overlay, there is a local DEM hillshade with hypsometric tint (`lib/demImagery.ts`).
- **Basemap gallery** (`lib/basemaps.ts`):
  - Local engineering basemap.
  - Opt-in providers: Esri World Imagery, EOX Sentinel-2 cloudless 2020, OpenTopoMap, OpenStreetMap and CARTO Dark.
    They need consent and are blocked by the Offline preset.
  - Cesium ion is offered only when `VITE_CESIUM_ION_TOKEN` is set.
  - After 8 tile errors the map falls back to the engineering basemap and shows a notice.
  - Provider credits appear in the legend and in Cesium's credit bar while a provider is active.
- **GIS tools:**
  - Distance measurement (geodesic) and a DEM cross-section profile (two points; NoData gaps; not exaggerated).
  - Cursor readout of latitude, longitude and DEM height.
  - North-up reset and PNG snapshot.
  - The legend states the terrain source (CRS and resolution for project DEMs).
- **Not done:**
  - Ion World Terrain is deliberately not offered: it would replace the project DEM.
  - Versions frozen before U2 show the flat fallback until they are re-frozen.

## U3: immersive Overview and site block (done)

- **Overview command centre:**
  - Primary readings come first: upper storage, renewable generation, net grid exchange, water demand met and
    electricity served. Secondary metrics are collapsible.
  - The stage switches between the **3D site block** (default) and the **GIS map**, and has a fullscreen exploration
    mode.
  - A floating "This hour" panel can be dragged, collapsed or hidden.
  - Clicking an active alarm selects its asset.
  - The cross-phase dependency chain P1→P2→P3→P4 shows engine values at the selected hour and links to each phase.
  - The forecast preview card points to Operations; no projection is shown unless it has been computed.
- **Site block** (`components/SiteBlock.tsx` and `lib/siteModel.ts`):
  - Terrain is the version DEM, with a flat slab when there is none. Strata walls give the physical-model look.
    Reservoir footprints are lowered under the simulated level for display, and the UI says so.
  - Water surfaces sit at the engine's end-of-hour levels and show spill text when spilling.
  - Every asset is placed at its own registry geometry:
    - Floating solar panels glow with the AC output.
    - Turbines and pumps spin and colour by unit state.
    - Penstock and return-pipeline beads move with the simulated flow.
    - Overhead lines come from registry electrical connections and glow with the flow.
    - Towns light at night in proportion to load served.
    - Agricultural fields, and deterministic vegetation.
  - Rain falls only when the step has rainfall, with density by mm and quality preset.
  - The sun follows `hour_ist` and irradiance; lighting can be overridden.
  - Camera: Iso, top, front and side presets; perspective or orthographic.
  - Views: cross-section clipping, underground mode (translucent terrain, buried pipes), exploded view, labels with
    source IDs.
  - Hover shows live values; click selects the asset everywhere.
  - Bloom by quality preset. Rendering stops when off screen; reduced motion renders on demand.
  - Glyphs are illustrative and scaled with block size, labelled as such. There are no HG-001 constants: slot suffixes
    (RES001/RES002) map to the upper and lower reservoirs for every project.
- `useReducedMotion` now honours the Settings motion preference.
- **Known issues:**
  - drei `Html` logs "synchronously unmount a root" warnings in the dev StrictMode build. Check in the production build
    (UI-T12).
  - The lower reservoir label can overlap the facility cluster labels on HG-001.

## U4: cinematic introduction and environment (done)

- **Intro** (`components/Intro.tsx`, lazy):
  - Sequence: logo with an orbiting particle → Earth (Cesium globe with **Natural Earth II bundled with CesiumJS**,
    served locally, no network) → India → the **active project's own location**, from the registry centroid and extent
    with a beam from orbit → the version DEM hillshade → phases P1–P4 revealed in order with captions → hand-over.
  - The progress bar counts **real** requests: registry, terrain, runs and steps. The intro waits for data before
    handing over, but Skip, Esc or Enter is always available.
  - It plays once (`introSeen`). Replay it from Settings or the command palette ("Replay cinematic intro").
  - With reduced motion there is no flight: a static card continues as soon as the data is loaded.
- **Basemap gallery:** "Natural Earth" added (local, offline, world scale).
- **Environment in the site block:**
  - Sun position and colour follow `hour_ist`; daylight only where the engine's POA > 0.
  - Rain streak density comes from `rainfall_mm`.
  - Haze thickens with rainfall.
  - At night, settlement lights scale with load served.
  - Spill text appears on reservoirs when the engine spills.
- **Not implemented:**
  - Lightning, thunder and wind effects. The engine has no wind field, and illustrative weather is not invented.
  - Waterfall particles at spillways.

## U5: phase experiences (done)

- **Workspace switcher** (`components/PhaseStage.tsx`) on every phase Monitoring tab: Analytical / Site block /
  Geographic, all for the same selected hour.
  - Site block and GIS show only that phase's assets by default; reservoirs and terrain always stay. A button shows all
    phases.
  - Asset selection is shared through the app store, so the AssetPanel, SLD, twins and other screens stay in sync.
  - Site block gained a `focusPhase` filter for infrastructure and power lines.
- **Phase analytics** (`components/PhaseViz.tsx`). Every value is an engine step field; the drawings are schematic and
  labelled.
  - **P1:**
    - Flood and drought indicator chips: spill, the 90 MCM controlled-release and 20 MCM conservation thresholds, lower
      overflow, supply shortfall, rain.
    - Schematic reservoir cross-section: engine level and storage, run range bar, animated spill.
    - Elevation–storage plot of the engine's own level/storage pairs (no client-side curve).
    - Hourly water balance per reservoir from the engine ledger terms, with the engine residual shown.
  - **P2:**
    - Generation path from reservoir and sunlight to the plant bus. Links animate only when the engine reports output.
    - Hydro vs solar contribution (hour and run), with curtailed and inverter-clipped energy hatched.
    - The twins already state that rotation is a visual cue, not shaft speed.
  - **P3:**
    - Active-power flow: hydro, solar and import → bus → each served load, export and losses, with unserved load marked.
    - Main and distribution transformer loading gauges. No temperatures.
  - **P4:**
    - Water–energy dependency: pumping power needed vs served for water distribution, irrigation and return pumping,
      with power-limited marking.
    - Per-zone DR-001 pumping stages: flow, lift, friction, power. Flow dots animate only when flow and power are both
      > 0.
    - Leakage remains labelled as simulated truth. Detector leak evidence stays in the Anomalies tab.
- **SVG animations** are removed under reduced motion.
- **Deferred:**
  - P1 forecast overlay. The forecast lives in Operations; the timeline forecast boundary comes in U6.
  - Substation walkthrough mode.
  - Transparent-terrain toggle in GIS. The site block already has the underground mode.

## U6: Operations lab and Central AI (done)

- **Operations is now a simulation laboratory** with three tabs:
  - **Simulation lab:** new comparison, saved comparisons, results, and run-vs-run.
  - **Look-ahead forecast**
  - **Demo, data and admin:** demo set, uploads, system status, audit, users.
  - While simulating, an honest status line says the server returns when every mode has finished. Per-hour progress is
    not reported, so none is shown.
- **New comparison visuals** (`components/LabViz.tsx`, from persisted KPIs and steps):
  - Diverging KPI-difference bars against the baseline.
  - Hour × mode heatmaps for net grid exchange and return pumping. Clicking a cell moves the shared timeline.
  - Water and energy balance verification: the largest engine residual per run, for system, upper, lower, supply
    ledger and electricity.
- **Forecast boundary on the timeline:**
  - Issuing a forecast stores `{runId, asOf, horizon}`.
  - The timeline hatches the horizon after the cutoff in violet and adds a legend entry.
  - Switching project clears it.
- **Central AI:**
  - **`AiOrb`:** shows only observed states: idle, processing (request in flight), answered (2.5 s after a response),
    error, and unavailable (readiness failed). There is no speaking state.
  - **Context strip:** run, hour, as-of mode, selected asset and phase, turn count.
  - **Per-answer tools:**
    - Copy and Export (.md, with the evidence and document list).
    - Read aloud: disabled until an audio engine registers (A0–A7).
    - The reported pipeline: route → tools (count) → knowledge (docs) → LLM (used or not) → latency, all from
      `answer.metrics`.
  - **Evidence links:** arguments that carry a `step_index` or `asset_code` become "hour N" and "open asset" links.
    "Open asset" selects the asset and opens its phase screen.
- **Audio integration point** (`lib/audioEvents.ts`):
  - Typed `AudioEvent` union and `registerAudioSink`, `emitAudio`, `audioAvailable`.
  - No playback and no sink. The orb emits `ai.state`, and read-aloud emits `speech.request` only once a sink exists.
- **Observed (backend, not changed):** "Give me an overview of this run" was routed to `knowledge` with a run
  selected, so the answer said that no run data was available. Logged in KNOWN_ISSUES at U11.

## U7: Project Studio redesign and audio readiness (done)

- **Projects gallery** (default; the table stays available through the Gallery/Table switch):
  - Each card shows a thumbnail from that project's own latest-version DEM (`/api/versions/:id/terrain`, the same
    cache key as `useTerrain`).
  - Without a DEM it shows an honest "no frozen version" or "no DEM in this version" placeholder. HG-001 data is
    never used for another project.
  - A lifecycle ring counts the stages complete: data, validated, frozen version, simulated. Stages come only from the
    project list fields.
  - The existing open, duplicate and archive actions and their confirmations are unchanged.
- **Lifecycle stepper** (`StudioStepper`) on Data Workspace, Data Validation, Twin Configuration and Simulation Jobs.
  Each step opens its screen. It uses the project list record; the detail record has no latest version or run.
- **Unchanged:** the five Studio screens, immutable versions, job progress and cancellation, HTML/CSV reports, upload
  rejection details, approved assumptions, and scope clearing on project or version change (store `setScope`, which
  now also clears `forecastMark`).
- **Audio readiness** (no playback, no audio dependency):
  - Settings → Audio shows the planned layout: master toggle, master volume, 8 categories. All controls are disabled
    while no audio engine is registered, with an explicit "not available yet" explanation. Audio stays muted.
  - `lib/audioEvents.ts` events: `scope.change`, `timeline.step`, `timeline.play`, `alarm.raised` (detector alarms at
    their **detection** hour only), `alarm.acknowledged`, `ui.navigate`, `ui.toggle`, `intro.stage`, `ai.state`,
    `speech.request`.
  - `lib/audioBridge.ts` (`useAudioBridge`, mounted in the shell):
    - emits `scope.change` on project, version or run switch, so a future engine can stop stale loops;
    - emits `alarm.raised` only on a forward single-hour advance during playback, at most once per alarm per run.
      Scrubbing or jumping never replays historical alarms.
    - Visual alarms do not depend on it.

## U8: universal asset explorer (done)

- **New screen "Asset Explorer"** (`screens/AssetExplorer.tsx`), in the main navigation after the four phases. It was
  added only now that it works.
  - **Hierarchy:** phase → asset type → asset, with filtering by project asset ID, slot code, name or type. A per-phase
    layer checkbox hides that phase's connected assets in the viewer.
  - **Viewer** (`components/AssetViewer.tsx`, lazy):
    - Shows the selected asset on a pedestal, with up to 14 directly connected registry assets arranged around it.
      Dashed links are labelled with the connection type and direction.
    - Glyphs are the illustrative site-block glyphs. Unit running state follows the selected hour.
    - Controls: orbit, pan and zoom; iso/top/front/side presets; solid or wireframe; transparent materials; lighting
      presets (studio, day, night); section plane; exploded spacing; isolate; two-point distance measurement (labelled
      **model units**, not engineering dimensions); PNG screenshot; fullscreen.
    - Clicking a neighbour opens it.
  - **Inspector:** the existing `AssetPanel` (engine readings at the hour, registry design parameters, ports and
    connections, sensors, alarms, inspection, decisions, Ask Central AI).
  - **Side-by-side comparison:** registry fields of two assets. Missing parameters show as blanks, never estimates.
  - **Annotations:** a per-project, per-asset note kept in localStorage only. It is never sent to the server or the AI.
- **Not implemented, because no supporting data exists:**
  - GLB/glTF models (no licensed asset models in the repo).
  - Area measurement.
  - AR/WebXR export.
  - Sensor-history charts: the AssetPanel shows the available sensor list; history stays on the phase screens.

## U9: presentation and jury mode (done)

- **`components/Presentation.tsx`.** Start it from the header (presentation icon) or the command palette ("Start
  presentation mode"). It goes fullscreen and hides the navigation. Esc exits; PageUp/PageDown or Alt+←/→ change
  chapter.
- **Seven chapters.** Each picks a real persisted run of the active project, preferring a run without what-if events,
  and opens the relevant screen. The hour of interest comes from that run's own data:

  | Chapter | Run | Hour of interest | Screen |
  |---|---|---|---|
  | 1 Normal operation | SCN-001 | Peak solar | Overview |
  | 2 Monsoon | SCN-002 | Peak rainfall | Watershed |
  | 3 High solar and return pumping | SCN-004 | Peak pump power | Generation |
  | 4 Leak detection | SCN-009 | First **detector** leak alarm `detected_step`; never the injected truth | Water |
  | 5 Grid outage | SCN-010 | First hour with the scenario's `grid_outage` event | Electrical |
  | 6 Evidence-grounded AI | Leak run | Same as chapter 4 | Central AI; questions are asked live by the presenter |
  | 7 Scenario comparison | Latest saved comparison | — | Operations lab |

- **Large KPI tiles** are computed from the step at the shown hour, and the run ID and "calculated, synthetic" are
  always visible.
- **Missing runs are stated, not faked.** For example, HG-001 currently has **no SCN-010 run**, so chapter 5 says to
  prepare the demo or run SCN-010.
- **Automatic tour:** plays each chapter's run from its hour for 20 s, then advances.
- **Narration hook:** `presentation.chapter` audio event. No narration plays.

## U10: responsive, accessibility, quality, performance (done)

- **WebGL fallback** (`components/GLBoundary.tsx`):
  - Checks capability once and catches errors around the Overview stage, the phase site block and GIS views, and the
    asset viewer. The twins keep their own boundary.
  - The fallback explains that every value remains on the analytical panels.
- **Quality presets reach Cesium:** `resolutionScale` from the render budget (×0.85 on Low), FXAA on or off, and a
  frame cap of 20/30/60 fps for Low/default/Ultra. The site block and asset viewer already used `renderBudget`: DPR,
  bloom, shadows, particle share, antialias.
- **Performance meter:** Settings → Rendering quality → "Show performance meter", or the palette. It shows the frames
  the browser actually presented per second, the worst frame time, the DPR and the preset.
- **Measured (2026-12-23):**
  - Environment: headless Chrome via DevTools, Windows 11, 14 cores, ANGLE Intel(R) Graphics (D3D11), 1600×1000,
    DPR 1.
  - Overview site block (HG-001, SCN-002 run): **60 fps** at Ultra, High, Balanced and Low, measured over 5 s each.
    60 is the browser's frame cap, so this shows no headroom. Modest-hardware numbers still need a manual run with the
    meter (HEAVY_TESTS UI-T19).
- **Production bundle** (`vite build`, written to a temp directory):

  | Chunk | Size | Gzipped | Loaded |
  |---|---|---|---|
  | Main `index` | 425 kB | 130 kB | always |
  | ECharts | 525 kB | 176 kB | always |
  | three / drei (`OrbitControls` chunk) | 893 kB | 241 kB | lazy |
  | SiteBlock | 157 kB | 54 kB | lazy |
  | Cesium (`widgets`) | 4.26 MB | 1.15 MB | lazy, only when a GIS view or the intro opens |

  Every screen is its own lazy chunk.
- **Mobile (390×844):**
  - No horizontal page overflow on Overview, Watershed, Asset Explorer, Central AI or Operations.
  - Phase and Operations tab bars scroll horizontally.
  - Explorer and phase-stage grids use `minmax(0,1fr)` and `min-w-0`.
  - The site-block camera toolbar drops below the stage switcher on small screens.
  - Bottom navigation, the compact timeline and the "More" palette are unchanged from U1.
- **PWA:** evaluated, not added. A useful offline PWA needs a cache strategy for the 4 MB Cesium chunk and the API, and
  a stale-cache policy for engineering data. Recorded as a follow-up.

## U11 — acceptance and docs (2026-12-23)

- **Check scripts** follow the new UI: hour control `[role="slider"][aria-label="Simulation hour"]` (Home, then
  ArrowRight), and nav buttons by full screen label, in `tools/visual-check/check.mjs` and `tools/frontend-stack/*.mjs`.
  Not re-run yet (HEAVY_TESTS UI-T20).
- **After screenshots:** `screenshots/after/` holds the 13 views matching `before/` (00–12), plus
  `13-Asset_Explorer` and `14-Presentation`. 1600×1000 at DPR 1; mobile 390×844 at DPR 2. No console errors other
  than the known dev-only warnings.
- **Docs:** FRONTEND_GUIDE (selectors, basemap policy, new components, audio interface, bundle size),
  DEVELOPMENT_GUIDE (record table), FRONTEND_PROGRESS, KNOWN_ISSUES (UI upgrade section), AGENTS.md (UI rules pointer),
  `ASSET_LICENCES.md`, `MILESTONE_REPORT.md`.

## U12 — HydroGrid visual identity (2026-12-23)

Review against the reference video showed the intro, the terrain block, the reservoir section and the colour scheme
were too close to it. Replaced with original designs; data, behaviour and integrity rules unchanged.

- **Theme:** graphite neutrals (`#0a0b0d` canvas, `#121418` panels) with an indigo accent `#8ea2ff`; AI violet moved to
  `#d38cf5` to stay distinct; light theme accent indigo `#4f5bd5`. Water blue and energy amber keep their meaning.
- **Mark:** `components/Logo.tsx`, a closed loop of water (blue) and energy (amber) arcs around the grid bus.
- **Intro:** `components/Intro.tsx` draws the closed loop P1 → P2 → P3 → P4 → P1 link by link with registry asset counts
  per phase and the real four-request progress. Cesium is no longer loaded for the intro.
- **Site block:** pale clay relief with GPU contour lines (interval chosen from the block's relief, every fifth major),
  graphite cut faces, indigo cut line, 1 km floor grid, elevation scale with the DEM range. Trees are off by default
  (toggle in the toolbar). Shadow bias fixes acne on the light surface.
- **Reservoir section:** curved bed over an earth-hatch band, water clipped to the bowl, ▽ level symbol, dashed run
  limits, fill dimension, mono caption.
- **Labels:** `components/Labels3D.tsx` replaces drei `Html` (no extra React roots).
- **Engineering twins:** the four scenes were rebuilt with more detailed (still representative, not to scale) geometry:
  - **Shared stage:** a studio environment built from Lightformers (no download), ACES tone mapping, contact shadows,
    bloom and vignette (render budget permitting, off with reduced motion), an eased camera fly-in and an auto-orbit
    toggle.
  - **Dam:** concrete dam with crest road and radial spillway gates, spiral casings, generators, an intake tower, a
    penstock on supports and a powerhouse hall with a crane.
  - **Pumping:** pump sets with volute, coupling guard and motor, risers with valves, an intake bay and the return main
    on supports.
  - **Floating solar:** a float grid, textured module rows, moorings, a floating cable and an inverter station.
  - **Substation:** gantries, breakers and disconnectors, transformers with radiators and cooling fans, sagging PCC
    conductors and a switchgear lineup.

  Tags are graphite cards with leader lines. Per-block solar tags only appear for the block in focus. Fan rotation,
  particles and module glow are visual cues tied to the loading in the run, not measurements.
