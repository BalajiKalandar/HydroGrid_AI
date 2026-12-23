# U0: UI/UX upgrade audit and creative direction

## Baseline

- **Baseline commit:** `45f8f2b` on `main`. This was the state of `origin/main` when the upgrade started.
- **Recovery checkpoint:** local annotated tag `pre-ui-upgrade` on `45f8f2b`. It has not been pushed.
- **Services:** all were healthy in dev mode (`docker-compose.yml` with `tools/dev/compose.dev.yaml`): web 5173, api
  3001, intelligence 8000, db 5440, plus minio and mqtt.
- **Baseline tests:** these are the last full results, recorded in `docs/HEAVY_TESTS.md`, batch 2:
  - pytest: all passed.
  - API integration: 23/23.
  - Web unit tests: 31/31.
  - Browser walk-through: 24/24.
  - Web and API `tsc`: clean.
- **Before screenshots:** `docs/ui-upgrade/screenshots/before/`. There are 13 views: 12 desktop screens at 1600×1000
  and the Overview on mobile at 390×844. No page errors were recorded.

## Missing reference material

The master prompt refers to the following documents. None of them is in the workspace:

- `HydroGrid_AI_Complete_Project_Context.md`
- `HydroGrid_UI_NextLevel_Prompt.md`
- the Intelligent Audio specifications

The work uses the repository docs instead (`docs/`, `AGENTS.md`). Audio is limited to the UI surface and typed event
interfaces. Playback is A0–A7 and is not authorised.

## Reference video

The reference video is `reference video for ui inspiration.mp4`. It is not committed and is excluded locally.

It shows a hackathon demo for another product. These ideas are taken from it:

- A logo intro on deep navy with an orbiting particle.
- A glowing globe with a cyan atmospheric rim. India is highlighted, with beam lines and a caption ("Zoomed into …
  basin").
- A satellite basemap of the reservoir with a floating info panel.
- A 3D **site block**: a grass-topped slab with a soil cross-section on its sides, translucent water with sparkle, and a
  rotating camera.
- A left rail with a project list, a 2D/3D toggle and a legend. The header has title chips and a single cyan call to
  action.
- A right column with KPI tiles, a terrain/water **cross-section profile** chart and a bar chart.

No assets, names or branding from the video are reused. The video's satellite imagery is decorative. HydroGrid shows
real basemaps only with opt-in consent, and shows the project DEM otherwise.

## Weaknesses of the baseline UI

1. **Flat dashboard.** Every screen is a grid of opaque cards on a flat background. There is no depth, atmosphere or
   focal point, and the Overview does not feel like a flagship view.
2. **Schematic map without a basemap.** The Overview GIS draws registry geometry on a blank globe (`baseLayer:false`).
   Projects other than HG-001 render on flat ground because the terrain endpoint serves only the built-in DEM.
3. **Dense header.**
   - Status chips, the project and version selectors, a run selector up to 28 rem wide and the new-run button share
     one row.
   - It has no search, theme, settings or fullscreen control.
4. **Navigation.** Grouping and labels were developer-oriented ("P1 Watershed"). Project Studio's five tools took a
   full group, and there was no settings or help entry.
5. **Timeline.**
   - It was a functional slider with a daylight/alarm strip.
   - Missing: rainfall, injected-event markers, severity, scrubbing on the track, range selection and a speed control
     beyond 4×.
6. **Single dark theme, hard-coded chart chrome.** ECharts colours were constants, so a light theme could not work.
7. **No command palette, keyboard transport, reduced-motion setting or quality presets.**
8. **HG-001 constants.** Most were removed in batch 2 (`usePlantRatings`, `useSourceIds`). The rest are in the 3D
   scenes and the terrain path, which are U2 and U3 work.

## Creative direction

**"Living water–energy twin at night."**

- **Palette.** Deep-ocean canvas (#050B14) with layered midnight-navy glass. Hydro cyan is the single accent. Each
  domain has its own colour: reservoir blue, renewable emerald, solar amber, and intelligence violet for AI. Status
  colours keep their meaning and always come with an icon or label.
- **Typography.** Space Grotesk for display headings and large numbers, Inter for the interface, and JetBrains Mono for
  identifiers and timestamps.
- **Depth.** Translucent glass panels with a hairline gradient edge, a faint engineering grid and atmospheric radial
  light. The control-room theme removes translucency and glow for maximum legibility. The light theme is aimed at
  offices and printouts.
- **Signature elements:**
  - the global simulation timeline (U1);
  - the 3D site block, which carries the project DEM's cross-section on its sides (U3);
  - a globe → India → site intro driven by real loading (U4).
- **Honesty.**
  - Every visual is driven by the run's steps, detector alarms or uploaded project data.
  - Synthetic terrain and illustrative geometry are labelled.
  - Nothing is invented, interpolated or presented as measured.

## Information architecture (U1)

- **Overview**
- **Project Studio:**
  - Projects
  - Data Workspace
  - Data Validation
  - Twin Configuration
  - Simulation Jobs
- **Engineering phases:**
  - Watershed and Reservoir
  - Hybrid Power Generation
  - Electrical Transmission
  - Water Distribution and Pumped Storage
- **Control room:**
  - Operations and Simulation
  - Central AI
- **Settings and Help** (drawer)
- **Asset Explorer** joins in U8, once it works.

Global elements:

- **Header:** identity, project and version, run, simulated time, API state, active alarms, unacknowledged alarms,
  search (Ctrl+K), audio (disabled, A0–A7), theme, settings and fullscreen.
- **Mobile:** bottom navigation with five destinations plus "More", which opens the command palette.
