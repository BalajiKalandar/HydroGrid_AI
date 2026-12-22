# Frontend progress (feature/frontend-digital-twin)

Owner: frontend agent (UI/UX, GIS, engineering digital twins). Scope: `apps/web` only, plus the isolated
dev-stack override in `tools/frontend-stack/`. No changes to `apps/api`, `services/intelligence`,
migrations, synthetic configuration, shared contracts, `package.json` dependencies or `pnpm-lock.yaml`.

## Status

| Milestone | State | Summary |
|---|---|---|
| F1 Professional UI/UX | done | Dark control-room design system, new shell/navigation, KPI tiles, status indicators, chart system, playback timeline |
| F2 Advanced GIS | next | Cesium styling, animated water/electricity flows, labels, legend, camera, playback |
| F3 Engineering twins | planned | Three.js / R3F views: turbine, floating solar, transformer/substation, pumping station |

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
```

`.env` is local and git-ignored (copied from `.env.example` with local-only passwords).

## API requirements for Codex (backend)

| # | Need | Why | Priority |
|---|---|---|---|
| R1 | Read-only endpoint for the generated M1 terrain (DEM, 100 m, EPSG:32643 + vertical datum note), e.g. `GET /api/geography/terrain` returning a heightmap (grid + extent + CRS) or Cesium quantized-mesh/heightmap tiles | F2 "visualize the existing generated terrain": the DEM is produced by the intelligence generator into `data/generated/` and is not served by the API today; the web app must not fabricate terrain | high |
| R2 | Read-only catchment/subcatchment and river/stream geometries from the M1 generation if they exist beyond the registry polygons | Hydrology context layer on the map | medium |
| R3 | Rated capacities in a machine-readable form on `/api/assets` design parameters (already partly present) for hydro units, FPV blocks, pumps, transformers and PCC limits | Let the UI derive capacity bars/3D scales from the registry instead of constants | low |

## Integration notes

- No dependency or lockfile changes: `three`, `@react-three/fiber` and `@react-three/drei` are already declared in
  `apps/web/package.json`.
- `tools/frontend-stack/compose.override.yaml` is new and only used by the frontend agent; it adds the dev-server origin
  (`:25174`) to `CORS_ORIGINS` through compose environment, not through API code.
- The visual-check and acceptance selectors were preserved (button names via `aria-label`, `select[aria-label="Simulation run"]`,
  `input[aria-label="Simulation hour"]`, "Saved comparisons", tab roles, "API ready", single-line text "Main TRF 30 MVA").
