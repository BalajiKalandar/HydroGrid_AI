# 06 — Acceptance criteria

## How to read the status column

| Status | Meaning |
|---|---|
| **verified** | Checked on 2026-12-23, either by a manual run against the live stack or (PS3 only) by counting directly from the code, with the result recorded here |
| **not yet verified** | Implemented in code, not yet exercised |

**There are no automated Project Studio tests yet.** `services/intelligence/tests` and `apps/api/tests` contain none, and
no existing suite was re-run for this change (see [HEAVY_TESTS.md](../../HEAVY_TESTS.md)). Nothing here is a measured
accuracy claim: residuals are calculated balances of synthetic designs.

## Criteria

| # | Criterion | Status | Evidence / note |
|---|---|---|---|
| PS1 | Built-in HG-001 appears as a read-only project with v1, and its existing runs are attached to it | not yet verified | Migration 0010 backfill. A write returns 403 (`requireProject`) |
| PS2 | Create a project; the code is unique; measured or mixed data is refused while authentication is off | not yet verified | 409 duplicate code; 403 measured or mixed |
| PS3 | Catalogue lists 58 datasets with R/C/O codes, T1 limits and upload limits | verified | 58 datasets (R 35, C 13, O 10) counted from `catalogue.DATASETS` |
| PS4 | Packages download (`blank`, `xlsx`, `xlsx-hg001`, `hg001`, `hg003`, `invalid`, `dictionary`) | not yet verified (all kinds) | `hg001` and `hg003` kits were used in PS7 and PS8 |
| PS5 | A ZIP kit uploads; datasets replace the draft per path; originals are kept with SHA-256 | verified (HG-003 ZIP, smoke run) | Conflict and partial paths not exercised |
| PS6 | L1–L6 findings carry layer, severity, dataset, record, field and action; per-layer counts are stored | verified (HG-003) | L4 warning "DEM declares no NoData value"; L5 warning about the return pump needing ≈ 3.83 MW at nominal head against its 3 MW rating |
| PS7 | HG-003 kit validates with 26 required assumptions, then becomes ready after approval | verified | — |
| PS8 | Round trip: HG-001 exported and re-imported as HG-002 is ready with 0 required assumptions after approving the exported assumptions; a 24 h SCN-001 hybrid run matches HG-001 | verified | Max relative step difference 1.98e-9; run IDs differ because the case differs |
| PS9 | Unapproved assumptions are never applied; revoking one returns it to "required" | not yet verified | Code path: `compile_kit` approvals only |
| PS10 | Freeze creates an immutable version; UPDATE or DELETE of frozen content raises | verified (freeze); not yet verified (trigger) | Smoke run froze v1 |
| PS11 | Freeze refuses stale inputs (no ready report for the current `inputs_sha256`) | not yet verified | — |
| PS12 | A job runs through all stages, logs residuals and persists the run with `project_id` / `version_id` | verified (HG-003 SCN-001 24 h hybrid) | Residuals: upper 3.9e-9 m³, lower 5.4e-10 m³, system 5.2e-9 m³, supply ledger 0, electricity 1.1e-9 W |
| PS13 | Comparison jobs store `project_id`; `/api/comparisons?project_id=` filters them | not yet verified | — |
| PS14 | Cancel a queued job (immediate) or a running job (at the next stage boundary, before persistence); re-run | not yet verified | — |
| PS15 | Switching project clears run, step, asset, comparison and AI question; operational screens without a version show `NeedsVersion` | not yet verified (browser) | `store.ts` `setScope` |
| PS16 | Runs, comparisons, uploads, upload search and knowledge search never cross projects | not yet verified | Query filters in place; see deferred tests |
| PS17 | Assistant refuses a run or conversation from another project (409); uses the version graph for evidence | not yet verified | — |
| PS18 | Invalid fixtures are rejected at the layer in their name | not yet verified | Fixtures: `L1_traversal.zip`, `L1_macro.xlsx`, `L1_formula.csv`, `L1_not_utf8.csv`, `L1_bomb.zip`, `L1_executable.exe`, `L2_efficiency_above_one`, `L2_missing_required_dataset`, `L3_duplicate_asset_id`, `L4_swapped_coordinates`, `L5_turbine_rating_infeasible`, `L6_three_turbines_unsupported` |
| PS19 | Existing HG-001 behaviour is unchanged apart from run IDs (code hash includes `forcing.py`) | not yet verified | Heavy suites H1–H6 not re-run; demo must be re-seeded |

## Deferred heavy tests

These are also listed in [HEAVY_TESTS.md](../../HEAVY_TESTS.md).

1. **Invalid fixtures.** The full matrix in the `invalid` package, uploaded through the API, with the expected layer and
   severity asserted for each fixture.
2. **Size limits.** A 100 MB ZIP at the limit and just above it (API 413/422 against the intelligence limit). The
   500-entry, 400 MB-uncompressed and compression-ratio bomb limits.
3. **Concurrent jobs and cancellation.** Several queued jobs (FIFO order; SKIP LOCKED claim); cancel at each stage,
   including during `hourly_simulation` of a multi-mode comparison; an API restart while a job is running.
4. **HG-003 scenarios.** Every scenario at 72 h in every dispatch mode, with conservation residuals logged.
5. **Cross-project isolation.** Runs, comparisons, uploads, upload search, knowledge search and the assistant (run from
   another project, conversation reuse, graph evidence) between HG-001, HG-002 and HG-003.
6. **Browser walk-through.** Projects → Data Workspace → Data Validation → Twin Configuration → Simulation Jobs, then
   switching project on the operational screens.
7. **HG-002 duplicate flow** through the UI: duplicate HG-001, approve the exported assumptions, freeze, run, and
   compare with HG-001.
