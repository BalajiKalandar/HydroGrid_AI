# UI upgrade U0–U11: milestone report

Date: 2026-12-23. Branch: `main` (local commits, not pushed). Scope: `apps/web`, check scripts and docs. The
engine, API contracts and data are unchanged; DR-001/DR-002 behaviour is untouched.

## What was delivered

| Milestone | Delivered |
|---|---|
| U0 | Audit of the existing UI, before screenshots, plan |
| U1 | Design tokens, three themes, new shell and navigation, command palette (Ctrl K), timeline with daylight/rain/alarm bands and range loop, mobile bottom navigation |
| U2 | Project DEM terrain served by the API and used in GIS, site block and thumbnails |
| U3 | Site block: 3D terrain block with reservoirs, infrastructure, power lines, underground view, cross-section, illustrative-geometry labels |
| U4 | GIS: consent-based basemaps (local default; external opt-in, off in Offline), measuring tools, cinematic intro |
| U5 | Phase workspaces on P1–P4: Analytical / Site block / Geographic, reservoir sections, water balance, generation path, power flow, loading gauge |
| U6 | Operations simulation lab (KPI deltas, mode heatmap, balance check), forecast horizon on the timeline, Central AI orb, answer tools, evidence links, typed audio events |
| U7 | Project Studio gallery with terrain thumbnails, lifecycle stepper, audio settings surface (disabled) and audio event bridge |
| U8 | Asset Explorer: hierarchy, 3D viewer (presets, wireframe, ghost, section, explode, isolate, measure, snapshot), compare, local notes |
| U9 | Presentation mode: 7 chapters over real runs, automatic tour, keyboard control |
| U10 | WebGL fallback, Cesium quality settings, FPS meter, mobile overflow fixes |
| U11 | Check scripts updated, after screenshots, licence manifest, docs |

## Integrity rules kept

- Every value shown comes from a stored run, the registry or the project's uploads; missing data shows a message,
  not a number (for example the presentation chapters needing SCN-006 / SCN-010 runs).
- Measured, synthetic, calculated and forecast data keep their labels; the forecast horizon is hatched on the timeline.
- Geometry in the site block and asset viewer is labelled illustrative.
- No actuation controls; AI answers remain advisory.
- External basemaps need consent and send only tile requests; no project data leaves the machine.
- Audio: interface only, no playback or audio dependency (A0–A7 not authorised).

## Verified during development

- `tsc -b --noEmit` for the web app after every milestone: 0 errors.
- Production `vite build`: success; main chunk 425 kB (130 kB gz), heavy views lazy.
- Screenshot walk-throughs of every screen at 1600×1000 and 390×844 with no horizontal overflow; water-balance residuals
  in the lab all below 0.001.
- 60 fps (frame cap) at every quality preset in headless Chrome (ANGLE, Intel integrated graphics).

## Not yet verified (see HEAVY_TESTS UI-T1…UI-T20)

Full regression suites, the updated visual/frontend check scripts, accessibility scan, real-device performance,
WebGL-disabled pass and production-build console check. Known issues are in KNOWN_ISSUES "UI upgrade U0–U11".

## Not implemented

GLB/glTF equipment models, map area measurement, WebXR, PWA/offline caching, audio playback.

## Screenshots

`screenshots/before/` (U0) and `screenshots/after/` (U11), same file names for the shared views.
