# Frontend progress (feature/frontend-digital-twin)

Owner: frontend agent (UI/UX, GIS, engineering digital twins). Scope: `apps/web` only, plus the isolated
dev-stack override in `tools/frontend-stack/`. No changes to `apps/api`, `services/intelligence`,
migrations, synthetic configuration, shared contracts, `package.json` dependencies or `pnpm-lock.yaml`.

## Status

| Milestone | State | Summary |
|---|---|---|
| F1 Professional UI/UX | done | Dark control-room design system, new shell/navigation, KPI tiles, status indicators, chart system, playback timeline |
| F2 Advanced GIS | done | Dark Cesium map, registry network layer with engine-driven animated flows, 2D / 3D relief, layers, hover tooltips, fly-to, legend, playback overlay |
| F3 Engineering twins | done | Three.js / R3F twins for dam + hydropower, floating solar, pooling substation and return pumping, driven by engine steps, telemetry and alarms |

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

## How to run the frontend against an isolated stack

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

## API requirements for Codex (backend)

| # | Need | Why | Priority |
|---|---|---|---|
| R1 | Read-only endpoint for the generated M1 terrain (DEM, 100 m, EPSG:32643 + vertical datum note), e.g. `GET /api/geography/terrain` returning a heightmap (grid + extent + CRS) or Cesium quantized-mesh/heightmap tiles | F2 "visualize the existing generated terrain": the DEM is produced by the intelligence generator into `data/generated/` and is not served by the API today; the web app must not fabricate terrain | high |
| R2 | Read-only catchment/subcatchment and river/stream geometries from the M1 generation if they exist beyond the registry polygons | Hydrology context layer on the map | medium |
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
