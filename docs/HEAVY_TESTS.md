# Heavy tests (run separately)

During fast development (DEVELOPMENT_GUIDE §5) only the quick checks run per commit. The suites below are
slow. Run them as a batch, for example before a release, a demo or a push of a large change, and record
results in the progress docs. Times are measured on the development laptop.

| # | Suite | Command (from `HydroGrid_AI/`) | Time | Covers |
|---|---|---|---|---|
| H1 | Full Python suite | `docker compose exec intelligence python -m pytest -q -p no:cacheprovider` | ~2 min | engine, conservation, AI, RAG, evaluation (242 tests) |
| H2 | API integration | `docker compose exec api pnpm test` | ~1 min | routes, persistence, MQTT (own test database) |
| H3 | Web unit tests | `docker compose exec -w /workspace/apps/web api pnpm test` | ~30 s | UI logic |
| H4 | Visual check | `docker compose -f tools/visual-check/compose.yaml run --rm --build browser` | ~2 min | 12 rendered screens; needs the demo seeded |
| H5 | Acceptance (main stack) | `docker compose -f tools/acceptance/compose.yaml run --rm acceptance` | ~3 min | spec 06, A1–A13 |
| H6 | Clean-start acceptance | `docker compose -p hydrogrid-fresh --env-file .env.example -f docker-compose.yml -f tools/acceptance/fresh.override.yaml up -d --build --wait`, then `docker compose -f tools/acceptance/compose.yaml run --rm -e WEB_PORT=15173 -e API_PORT=13001 -e ALLOW_RESET=true acceptance` | ~6 min | fresh volumes, LLM disabled (A10) |
| H7 | Assistant evaluation | see [docs/evaluation](evaluation/) | ~5 min | B8 grounding and refusal metrics |
| H8 | Full rebuild | `docker compose up -d --build --wait` | ~3 min | images, api + web type-check and build |

## After any isolated run

```powershell
docker compose -p hydrogrid-fresh -f docker-compose.yml -f tools/acceptance/fresh.override.yaml down -v --rmi local
docker compose -f tools/visual-check/compose.yaml down --rmi local
```

## Last full batch

| Date | Result |
|---|---|
| 2026-12-22 | H1 242 passed; H2 20/20; contracts 12/12; H3 18/18; H4 12 screens, 0 issues; H6 13/13 |
| 2026-12-22 (after DR-002) | H1 247 passed, 2 failed (SCN-010 outage test and leak false alarm from tank refill; both fixed, 77/77 re-run); H6 clean start 13/13 + S1/S2 |

## Changes since the last full batch (run the heavy suites before trusting these)

Append one line per commit that skipped heavy tests, and clear the list after a full batch passes.

- 2026-12-23 U12 visual identity, engineering twin rebuild, software-WebGL render budget: H1 283 passed, H2 pass, H3 31/31, contracts 12/12 (before the twin rebuild); H4 12 screenshots, 0 issues (M6 step given longer waits for CPU-only WebGL in the container).
- 2026-12-22 SRV tank map styling; hourly mode schedule in forecasts; district meters downstream of tanks: test_forecast, test_pumping, test_monitoring, type-checks only. H2–H4 not re-run since DR-002.
- 2026-12-22 what-if custom events on runs (engine code hash changed, demo re-seeded): test_custom_events, test_contracts, web node:test (29), type-checks, live API run; full pytest not re-run.
- 2026-12-22 Central AI explains the forecast hourly schedule: test_central, test_evaluation (25), one live question; B8 not re-run.
- 2026-12-22 run versus run card on Operations: web type-check and node:test (31) only; visual check not re-run.
- 2026-12-22 MQTT outbox retry and `unpublished_runs` in readiness: API tsc, outbox unit tests (2), live broker stop/start check (republished within 30 s); H2 API integration not re-run.
- 2026-12-22 authentication (viewer/operator) and uploads: type-checks only (user asked to defer testing). Needs H2, H6 and a live login/upload check.
- 2026-12-22 upload search (migration 0007, intelligence /uploads/chunks): type-checks and one chunking smoke call only.
- 2026-12-22 upload delete and self password change: type-checks only.
- 2026-12-22 PDF text extraction for upload search (new dependency pypdf 6.1.1, BSD-3): not run; needs an intelligence rebuild and a PDF upload check.
- 2026-12-22 alarm acknowledgement (migration 0008): type-checks only.
- 2026-12-22 audit log (migration 0009): type-checks only.
- 2026-12-22 what-if events in mode comparisons: type-checks only.
- 2026-12-22 run report shows what-if events and alarm acknowledgements: web type-check only (runReport node:test not re-run).
- 2026-12-22 CSV upload plot (`/api/uploads/:id/series`): type-checks only.
- 2026-12-22 unacknowledged-alarm badge; user management (list, create, role change, delete): type-checks only.
- 2026-12-22 single-run and comparison delete: type-checks only.
- 2026-12-23 Project Studio (HG-PDS v1.0, migration 0010, uncommitted): no automated tests. The following manual checks
  were done on the live stack:
  - HG-001 → kit → HG-002 round trip (max relative step difference 1.98e-9);
  - the HG-003 kit (26 assumptions, then ready);
  - one API smoke job (HG-003 SCN-001 24 h hybrid, residuals ≤ 5.2e-9).

  H1–H6 have not been re-run, and run IDs changed (code hash includes `forcing.py`), so the demo must be re-seeded.
  The following tests are deferred; see [06-acceptance](specifications/project-studio/06-acceptance.md):
  - **PS-H1**: the full invalid-fixture matrix per layer (`invalid` package) through the API;
  - **PS-H2**: the 100 MB ZIP limit (at and above), the 500-entry and 400 MB-uncompressed limits, and the
    compression-ratio bomb;
  - **PS-H3**: concurrent jobs and SKIP LOCKED claim order; cancel at each stage, including mid-run of a comparison; an
    API restart while a job is running;
  - **PS-H4**: every HG-003 scenario at 72 h in every dispatch mode;
  - **PS-H5**: cross-project isolation checks for runs, comparisons, uploads and upload search, knowledge search and the
    assistant (run and conversation from another project);
  - **PS-H6**: a browser walk-through of the five Project Studio screens and project switching on the operational
    screens;
  - **PS-H7**: the HG-002 duplicate flow in the UI (duplicate, approve, freeze, run, compare with HG-001).

  **Batch 2026-12-23** (live stack, throwaway ZT-0xx projects, deleted afterwards): 38/38 API acceptance checks and
  `tests/test_pds.py` (23 tests) pass; API integration 22/22, contracts and web UI logic pass.
  - Done: PS-H1 through the API (L1 files rejected for their content; L2–L6 kits in `test_pds.py`); PS-H2 100 MB limit
    (413) and bomb ratio; PS-H4 all 10 HG-003 scenarios at 72 h in hybrid mode (residuals ≤ 1.4e-8 m³, ≤ 1.1e-9 W);
    PS-H5 runs, comparisons, assistant run/project scope, knowledge search, version graph; PS-H7 via the API (HG-002
    duplicate reproduces HG-001 SCN-001 24 h, max relative difference 1.1e-14).
  - Still open: PS-H3 cancel of a *running* job (the 72 h test job finished before the cancel arrived; queued cancel,
    rerun and parallel jobs pass), API restart mid-job, other dispatch modes for every scenario, the 500-entry and
    400 MB-uncompressed limits, upload search isolation (needs authentication on), PS-H6 browser walk-through.

**Batch 2026-12-23 (2)**: pending Project Studio items and older type-check-only features. Run on the live stack with
throwaway ZT-020/ZT-021 projects, plus an isolated auth-enabled API (separate container, port 3011, throwaway database
`hydrogrid_authcheck`, MQTT off, separate upload bucket). All of these were deleted afterwards, except that the
`hydrogrid-authcheck-*` MinIO buckets remain and are empty.

- **Main stack, 34/34:**
  - B1 assess on a project run.
  - L1 rejection answers 422 and is still recorded.
  - ZIP limits: 500 entries accepted, 501 rejected; a ZIP expanding to 405 MiB (62.8 MiB compressed, ratio about 7)
    rejected.
  - Cancel of a running comparison: cancelled while at `validation`, persisted nothing.
  - API restart mid-job: the job is marked failed; the rerun completes.
  - All 10 HG-003 scenarios at 72 h in water-priority and grid-priority: all conserve, worst residual 1.8e-8.
- **Auth instance, 49/49:**
  - Login, bad password or token, viewer read-only (403 on writes, user list and audit), role change, password
    change, user delete, audit log.
  - Uploads: CSV with plot, text PDF with search, download, delete.
  - Upload search and list isolation between projects.
  - Leak run alarms and acknowledgement with user.
  - What-if comparison (event stored on its runs); comparison and run delete.
- **Web unit tests (including the run report):** 31/31.
- **PS-H6 browser walk-through:** headless Chrome over the DevTools protocol, all five Project Studio screens plus
  operational screens on HG-001 and on a project, and switching back. 24/24 after fixing two test-script checks.
  - It found hard-coded HG-001 ratings: "6 MW" units, "10 blocks", 15/25 MW grid limits, Overview bar scales, and "of
    10 MW" in the manual pump fraction.
  - It also found slot codes in the 3D twin card, hover label and alarm list.
  - All are fixed: ratings now come from the registry (`usePlantRatings`), and project registries now carry the solar
    plant's AC/DC capacity.
- **Still open:** cancelling a comparison while it is inside the engine stage. Cancellation is checked between stages,
  and the cancel arrived during `validation`.

## UI upgrade (U0–U11): pending tests

These are logged during development and run after U11. During development, only `tsc` and quick screenshot checks run.

- **UI-T1, themes:**
  - All 12 screens in cinematic, light and contrast themes; look for unreadable text, especially remapped `-300`
    shades and chart chrome.
  - Theme persistence across reload.
  - The theme cross-fade is skipped with reduced motion.
- **UI-T2, command palette:**
  - Ctrl+K opens it; Esc closes it and returns focus.
  - Arrow and Enter navigation.
  - "hour N" clamps to the run length.
  - A project switch through the palette clears run, step and asset.
  - The asset jump opens the right phase with the asset selected.
- **UI-T3, timeline:**
  - Scrubbing by pointer and touch.
  - Shift+drag range selection, loop playback and clearing the range.
  - Keyboard slider and global keys (Space, ←/→, Home/End) are ignored while typing in inputs.
  - Rain, alarm and event markers match the run's steps and anomalies on SCN-002, SCN-007 and a what-if run.
  - The speed control works at 8×.
- **UI-T4, accessibility:**
  - Keyboard-only walk through the navigation, drawer and palette.
  - Skip link, focus outlines and screen-reader names (axe scan).
  - Contrast ratios in all three themes.
- **UI-T5, responsive layout:** 390, 768, 1024, 1366, 1600 and 2560 px widths; mobile bottom navigation; header
  wrapping and run selector scroll on mobile.
- **UI-T6, quality and motion presets:**
  - The low and offline presets remove the blur.
  - Offline forces external tiles off.
  - Reduced motion stops pulse, ring and rise animations.
- **UI-T7, regression:** the full pytest, API, web and contracts suites; the production build; the PS-H6 browser
  walk-through updated for the new navigation labels.
- **UI-T8, project DEM (U2):**
  - On a disposable project (HG-003 kit): upload, validate, freeze. Then `/api/versions/:id/terrain` returns
    `project_dem`, and its bounds match the DEM's `bounds_wgs84`.
  - 2D hillshade and 3D relief render at the project location.
  - The cross-section matches the DEM values.
  - A version without a DEM returns `flat_fallback` with its reason, and the map shows the flat notice.
  - No HG-001 geometry appears on another project.
  - Clean up afterwards with the SQL cleanup script.
- **UI-T9, parser test:** `_display_grid` keeps NoData as null, caps the grid at 129, handles rotated UTM bounds, and a
  DEM with every cell NoData yields no grid. Add it to `test_pds.py`.
- **UI-T10, basemaps:**
  - Consent off: external entries are locked.
  - Offline preset: consent is forced off.
  - Each provider loads with its credit shown.
  - Blocking the tile host (DevTools request blocking) gives the fallback notice and the engineering basemap.
  - With `VITE_CESIUM_ION_TOKEN` empty, no ion entry; with a token, the ion entry loads.
- **UI-T11, GIS tools:**
  - Measurement distance against a known geodesic.
  - Profile with NoData gaps.
  - Snapshot PNG is not blank (requires `v.render()` before `toDataURL`).
  - North-up in 2D and 3D.
  - The cursor readout stays within the DEM bounds.
- **UI-T12, site block:**
  - Console is clean in the production build (`vite build` plus preview); check the drei Html warnings.
  - FPS at each quality preset.
  - Rendering pauses when off screen.
  - HG-001, HG-002 (same geometry as HG-001), HG-003 (own geometry and DEM) and a project without a DEM (flat slab
    notice).
  - Unit spin matches `hydro_unit_power_w` and `pump_unit_flow_m3_s`.
  - Rain appears only on hours with rainfall.
  - Selection syncs with the asset panel and the GIS.
  - Cross-section, underground and exploded views, and orthographic presets.
  - Fullscreen stage plus the floating panel drag, collapse and hide.
- **UI-T13, intro:**
  - First visit plays the intro; the second visit does not.
  - Replay works from Settings and from the palette.
  - Skip, Esc and Enter each leave at any stage.
  - Reduced motion shows the static card.
  - The intro hands over only after 4/4 loads.
  - Offline (network blocked except the app): the globe still renders from the bundled Natural Earth.
- **UI-T14, phase workspaces:**
  - For each phase, check the Analytical, Site block and Geographic views.
  - Phase filter and the "all phases" toggle.
  - Selecting an asset in the site block or map updates the AssetPanel and the SLD selection.
  - P1 water balance: the in/out terms match the hourly CSV columns for 3 sampled hours.
  - P2 contribution percentages match the KPIs.
  - P3 power flow: sources equal sinks within the losses.
  - P4: on a pump-trip or grid-outage run, the power-limited state shows and the flow dots stop.
  - Light theme readability of the SVG diagrams; reduced motion stops the SVG animations.
- **UI-T15, Operations lab and Central AI:**
  - Each tab renders.
  - KPI-difference bars match the table deltas.
  - Clicking a heatmap cell moves the timeline.
  - Balance check flags a run with an engine residual above 1 (inject one in a test fixture).
  - Issuing a forecast draws the timeline horizon; switching project clears it.
  - Orb states:
    - processing while a request is in flight;
    - error when the API is stopped;
    - unavailable when the readiness check fails;
    - answered, then idle.
  - Copy and Export produce the answer with its E and D references.
  - Read aloud works when a speech voice exists: stop, pause and resume, orb *speaking*. It is disabled with a reason
    when no permitted voice exists. (Updated for A5.)
  - Evidence "hour N" and "open asset" links navigate.
  - Investigate the dev-mode `removeChild NotFoundError` seen once while switching Operations → Central AI. Check the
    production build.
  - A project at another location flies to that location.
  - A project without a version or DEM does not crash.
- **UI-T16, Project Studio and audio readiness:**
  - Gallery cards for HG-001 (synthetic DEM thumbnail) and a project without a version (placeholder).
  - A project with an uploaded DEM shows its own hillshade.
  - Lifecycle ring and stepper match the table columns; the stepper navigates.
  - Gallery/Table switch keeps duplicate, archive and open working.
  - Switching project clears run, hour, asset, comparison, AI pending question and forecast mark.
  - Audio starts muted, and no AudioContext is created until Enable (updated for A1; covered by the audio smoke test).
  - Alarm policy unit tests cover:
    - no alarm on scrub or jump;
    - one alarm per id per session;
    - a new scope or session (A2, `audio.test.ts`).
- **UI-T17, asset explorer:**
  - Hierarchy filter, and layer toggles hide neighbours.
  - Clicking a neighbour in 3D re-centres on it; the inspector and the other screens follow.
  - Wireframe, transparent, lighting, section, exploded and isolate.
  - Measurement shows model units.
  - Screenshot downloads a PNG.
  - Compare table blanks for missing parameters.
  - Annotations persist per project and asset and are absent in another project.
  - On a non-HG-001 project, the hierarchy shows only that project's registry, with project asset IDs.
  - WebGL context-loss recovery when switching quickly between Explorer and the phase site blocks.
- **UI-T18, presentation mode:**
  - Every chapter opens the right screen, run and hour. Cross-check the hour against the hourly CSV: max rainfall,
    max pump power, the anomaly `detected_step`.
  - A missing scenario shows the message.
  - The automatic tour cycles and stops on exit.
  - Esc restores the navigation and exits fullscreen.
  - A project without demo runs shows the missing messages for every chapter.
  - Prepare SCN-010 (and SCN-006) runs on a disposable DB to see chapter 5 with data.
- **UI-T19, performance and responsiveness:**
  - FPS meter readings on a modest laptop (integrated GPU, DPR 1.25–2) for Overview site block, GIS 3D,
    Explorer and the intro, at every preset. Record the device.
  - Confirm no two render loops run when the site block is scrolled off-screen or the tab is hidden: `data-frameloop`
    and Cesium `useDefaultRenderLoop`.
  - WebGL disabled (`--disable-webgl`) shows the GLBoundary fallback everywhere.
  - Tablet 820×1180 and mobile 390×844 pass of every screen, including the presentation overlay and drawers.
  - Keyboard-only pass: tabs, palette, timeline slider, drawers, explorer tree.
  - axe-core scan of every screen in all three themes.
  - Production build: check that the dev-only drei `unmount` warnings and the `removeChild NotFoundError` are gone.
- **UI-T20, updated check scripts (U11):**
  - Run `tools/visual-check/check.mjs` and the `tools/frontend-stack` checks (`check-frontend`, `check-twins`,
    `check-hydraulics`, `check-intelligence`, `perf-measure`) against the new UI. They now use the
    `[role="slider"]` hour control and the full nav labels; fix any other selector drift they reveal.
  - Compare `docs/ui-upgrade/screenshots/after/` with `before/` for regressions in content (not style).

## 2026-12-23 heavy batch after A0–A7 (HEAD 7d97f29)

**Regression suites** (not affected by audio):

| Suite | Result |
|---|---|
| H1 | 283 passed |
| H2 | 23/23 |
| Contracts | 12/12 |
| H3 | 43/43 |
| tsc | 0 errors |
| H4 | 12 screenshots, 0 issues |
| H5 | 11 pass; A10 fails only because the dev stack has an LLM configured |
| H6 | 13/13 |

- **Build:**
  - Main chunk 477 kB raw / 146 kB gzip, about +16 kB gzip from the audio core being loaded eagerly. Making it lazy is still to do.
  - The old shared 3D chunk now builds under the name `SpatialAudio`.
- **Cleanup warning:** `down -v --rmi local` on hydrogrid-fresh also deletes the shared `hydrogrid/db:16-3.7-pgvector0.8.0` image. Rebuild it afterwards with `docker build -t hydrogrid/db:16-3.7-pgvector0.8.0 -f infrastructure/docker/db.Dockerfile infrastructure/docker`, or use `--rmi` with care.

**Audio, browser automation on HG-001** (HG-003 does not exist in this database; SCN-006 and SCN-010 runs were created for the test):
- **AUD-T2:** 10 scenarios × 6 screens. Pass, except that the distribution transformers hummed during a grid outage (fixed below).
- **AUD-T3:** 25/25.
- **AUD-T4:** pass.
  - 1 AudioContext and at most 8 loops over 20 navigation cycles.
  - **Not audio:** the app-wide DOM grows by about 3,800 nodes and 200 listeners per navigation cycle (2.1k → 78.7k nodes, heap 48 → 99 MB). Needs a separate investigation.
  - **Investigated 2026-12-23: dev-server only.** Per-screen isolation (Overview → screen → Overview, forced GC) on the Vite dev server: +650 to +1,650 detached nodes per visit on every screen, live DOM constant. Heap-snapshot retainer chain: `window.__registerBeforePerformReactRefresh` → React Refresh `helpersByRoot` → react-three-fiber root → `WebGLRenderer.domElement` → the old screen root (`div.hg-rise`). React Refresh never sees the R3F root's unmount commit, so every Canvas root (and its screen) stays referenced. The same test on a production build (`vite build` + `vite preview`): **0 nodes and 0 listeners per visit** on all screens tested. No application fix needed. Follow-up **UI-T1**: a 50-cycle production run to tell the remaining +0.1–0.4 MB heap per visit (query caches or a real leak) apart.
- **AUD-T6:** GIS, site and twin owners correct, and pan and gain follow the camera.
  - The asset-panel twin dialog was trapped by an ancestor's backdrop-filter (fixed).
  - "Spatial off" left a stale owner (fixed).
  - GIS camera movement was not driveable over CDP.
- **AUD-T7:** audio cost within noise (playing muted vs enabled, 36 % vs 48 % task CPU in one run, 32 % vs 31 % in the other).
- **AUD-T8:** 24/28. Esc focus loss, the clipped 390 px popover and the translucent popover are all fixed.
- **Speech:** read aloud and stop pass with local voices.
- **Fixes after the batch:**
  - Grid outage silences every transformer.
  - A detection at hour 0 can sound.
  - The twin dialog is rendered in a portal and closes with Esc.
  - The popover is opaque, full width on mobile, and returns focus on Esc.
  - Regression tests added (audio 13/13).
- **Still open:** AUD-T1 listening pass and AUD-T5 voice quality (need a human), Firefox/Edge, and the acknowledge failure path.

## Intelligent Audio heavy tests (A0–A7, plan)

Done during development:
- `pnpm exec tsc -b`.
- 12 audio unit tests.
- One real-browser smoke run (11/11 pass, headless Chrome, HG-001 SCN-009).

Still to run:

- **AUD-T1, listening pass on real speakers or headphones:**
  - Every category preview.
  - Each severity pattern, escalation and recovery.
  - Loop seams (no clicks).
  - Balance at the default volumes.
  - No clipping at master 100 % with a critical alarm over full ambience.
- **AUD-T2, scenario matrix SCN-001…SCN-010 on HG-001 and HG-003** (and HG-002 equivalence). For each scenario, play
  through the key hours and record which loops and alarms sounded (`diagnostics()` plus the event log), against
  specification §2.
  - Monsoon: rain and spill only with data.
  - Solar: no return pump without flow.
  - Leak: detection hour only.
  - Outage: transformers silent, tank-fed delivery continues.
  - What-if events.
  - 1–4 unit topologies.
- **AUD-T3, timeline semantics:**
  - Speeds 0.5×–8×.
  - Chart, heatmap and evidence jumps.
  - Backward seek.
  - Range loop (no replay).
  - Explicit restart (replays).
  - End of run.
  - Pause and resume of a critical repeat.
  - Acknowledge success and failure (API stopped).
- **AUD-T4, scope and lifecycle:**
  - Project, version and run switch.
  - Logout.
  - Session expiry.
  - Hidden tab and return.
  - HMR.
  - 20 navigation cycles with no growth in loops or contexts.
- **AUD-T5, voice:**
  - A browser with local voices.
  - A browser with only network voices (consent flow).
  - Offline quality.
  - Read aloud stop, pause and resume.
  - The answer changes or the project switches mid-speech.
  - A critical alarm preempts speech.
  - Presentation narration on, with chapter skip and Esc.
- **AUD-T6, spatial:**
  - GIS 2D and 3D, fly-to and fullscreen.
  - Twin camera presets and orbit.
  - Site block presets.
  - Twin over site block priority.
  - WebGL context loss.
  - Spatial off.
- **AUD-T7, performance:**
  - Bundle size before and after.
  - CPU, memory and FPS on the same hardware and preset, idle and playing with 8 loops.
  - Low, offline and software WebGL.
- **AUD-T8, accessibility and other browsers:**
  - Keyboard-only popover and settings.
  - Screen reader labels.
  - All three themes.
  - Mobile width.
  - Firefox or Edge in addition to Chrome.
  - Record Safari, iOS and Android as untested if unavailable.

## Engineering twin tools (2026-12-23, pending)

Toolbar on every twin:
- fullscreen;
- Iso, Front, Side and Top views;
- labels and flow toggles;
- per-twin audio (enable, then sample the selected component);
- PNG export.

Also:
- run-long loading strip with seek;
- double-click focus;
- tuned orbit, pan and zoom, pan bounds and keyboard control.

Done: tsc, and a headless Chrome check of the substation twin (views, labels, a strip click seeking to hour 21, no console errors).

Still to run:
- Fullscreen in a real browser for all four twins, including the asset-panel popup.
- Keyboard-only use of the twin.
- Touch orbit and pan on a tablet.
- PNG export with bloom on Ultra.
- Strip values against the Operations KPIs for HG-001 and HG-003.
- Re-run H4.

## HydroFlow (C0–C10, 2026-12-23, pending)

Done during development:
- API and web tsc are clean for the HydroFlow files.
- G0 pipe benchmarks ran (see HYDROFLOW_VALIDATION).
- The pilot runner case ran twice: directly, and through API → worker on the dev stack.
- Headless Chrome walk-through of every HydroFlow view, with no console errors.
- Migration 0011 applied on the dev database (additive).

Still to run:
- **HF-T1.** `pytest services/hydroflow/tests` inside the worker image (geometry, polymesh, DOE, surrogate, optimiser, allocation).
- **HF-T2.** H1/H2 API suites plus new route tests:
  - worker absent → 503 `hydroflow_unavailable`;
  - reference-pack fallback;
  - case dedupe;
  - cancel queued/running;
  - decision recorded once (409 on the second attempt);
  - viewer cannot POST.
- **HF-T3.** Intelligence suites, including the new evaluation case `hydroflow-absent` and the `get_hydroflow_evidence` statements. Check there is no regression in intent routing for existing cases ("runner" and "operating point" are new keywords).
- **HF-T4.** Cancellation of a running CFD case:
  - the process group is killed;
  - status ends `cancelled`;
  - the next queued case starts.
- **HF-T5.** Restart the worker during a run: the case is marked `failed` ("worker restarted"), never accepted.
- **HF-T6.** App starts and works with the worker stopped: the HydroFlow tab shows the reference pack, and no other screen changes.
- **HF-T7.** H4 screenshots, plus the HydroFlow views at 390 px and 1600 px.
- **HF-T8.** Memory: open and close the HydroFlow tab and the 3D runner 20 times. Check WebGL contexts and heap (see the DOM-growth issue).
- **HF-T9.** Verification loop end to end: optimise → verify → verdict → decision, and the Central AI answer cites the study as a recommendation.
- **HF-T10.** Reference pack: rebuild the API image and confirm the pack is served offline.
- **HF-T11.** Field AI: train, confirm the predeclared target verdict, compare CFD and AI planes for every held-out case, and check that `/fieldmodels/:id/predict` returns 409 for a non-deployable model and 422 out of distribution.
- **HF-T12.** Worker unit tests need pytest, which is not in the worker image. Run them with a pytest-enabled venv, or add pytest as a test-only dependency.
