# Codex instructions
Use Node 22, TypeScript, pnpm, Python 3.11 and uv. Keep three application services: web, api, intelligence. No Spring Boot or per-phase microservices. CesiumJS handles GIS; Three.js handles equipment views. Use shared contracts, SI units, UTC timestamps, stable asset and scenario IDs. Label synthetic data explicitly. Never actuate real infrastructure. Validate water and energy conservation; do not invent model accuracy. Keep secrets and restricted datasets out of git. Run builds and tests before commits. Read docs/architecture.md and ROADMAP.md. Prefer small end-to-end features over unused dependencies. Do not claim placeholders are implemented.

## P0 closed-loop requirement
Read docs/closed-loop.md. Implement four dispatch modes with deterministic constraints before LLM orchestration. Phase 2 owns allocation; Phase 4 owns pumping; Phase 1 receives return water at the next timestep; Phase 3 supplies demand and export limits. Never imply perpetual energy or unrestricted catchment discharge. Test both reservoir balances and electricity balance, shortages, spill, pump faults and full/empty storage. No additional service. Manual requests cannot bypass limits.

## Approved HG-001 specifications
Read docs/specifications/01-case-study.md through 07-implementation-plan.md before feature work. These govern engineering and MVP scope; preserve existing ADRs and service boundaries. Migrate legacy config/contracts in M0, not in this documentation change. Document provisional parameters and medium-level decisions; escalate architecture/capacity changes. Update status/issues and test each milestone. No hidden solver fallback or AI actuation.

## Working on main
All development now happens on `main` in one working directory (frontend and backend together). Follow docs/DEVELOPMENT_GUIDE.md for setup, the per-area checklist, tests before every commit and known pitfalls. When the editor is opened on the parent `DPMS CATLOG` folder, only `HydroGrid_AI/` is writable; sibling projects are read-only references (DEVELOPMENT_GUIDE §9).

## UI rules
Before UI work read docs/FRONTEND_GUIDE.md (selectors the checks rely on, basemap consent policy, illustrative-geometry labels, no actuation controls) and docs/ui-upgrade/. External basemaps stay opt-in and off in Offline mode; Intelligent Audio (A0–A7) is implemented: follow docs/AUDIO_GUIDE.md (muted until an explicit gesture, detection-only alarms, no audio downloads).
