# HydroFlow API

All routes live on the HydroGrid API (port 3001) under `/api/hydroflow`. They follow the global authentication rules: `GET` needs any signed-in user, and every other method needs an operator. The CFD worker (port 8100, compose profile `hydroflow`) is internal; only the API calls it.

The API maps errors as follows:

| Error | Response |
|---|---|
| Worker not running | `503 hydroflow_unavailable`, with the command that starts it |
| Worker 4xx | Passed through as `hydroflow` |
| Worker 5xx | `502` |
| Validation failure | `400 invalid_request` |

When the worker is absent, read routes fall back to the reference pack (`provenance: "reference_pack"`).

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/status` | | `worker_online`, `worker` (queue, running, threads), `capabilities` (solver, envelope, mesh levels, geometry manifest, duty, gates), `reference_pack` summary |
| GET | `/cases` | `?tag=manual\|doe\|verification\|mesh_study` | Persisted cases plus reference-pack cases. Running cases are refreshed from the worker. |
| POST | `/cases` | `{flow_m3_s 6–15, opening 0.3–1, mesh_level 0–2, iterations 600–4000, tag manual\|mesh_study}` | `202` case record. Deduplicated by content-addressed ID `r-…`. |
| GET | `/cases/:id` | | Case record (status, stage, iteration, performance, checks, cavitation, gates, mesh quality, hashes) |
| GET | `/cases/:id/result` | | Full result: histories, residuals and gates. Read from MinIO, then the worker, then the reference pack. |
| GET | `/cases/:id/fields` | | Viewer fields: blade-to-blade planes at 10/50/90 % span, meridional averages, blade loading, blade surface |
| POST | `/cases/:id/cancel` | | Cancels a queued case, or requests cancellation of a running one (process group killed) |
| POST | `/datasets/generate` | `{n 1–96, skip}` | Queues the next `n` Sobol DOE cases |
| GET | `/datasets/doe` | | DOE counts by status, region split, design description |
| POST | `/models/train` | | Trains a GPR on accepted DOE cases and persists the summary. Returns metrics against predeclared targets and the `deployable` flag. |
| GET | `/models` | | Model summaries, newest first |
| GET | `/models/:id/hill-chart` | | Surrogate on a 31 × 29 (Q, opening) grid with OOD flags |
| POST | `/models/:id/predict` | `{points: [[Q, opening], …] ≤ 2000}` | Predictions with uncertainty and OOD flags |
| POST | `/fieldmodels/train` | | C8 field AI baseline: POD + GPR on the blade-to-blade pressure planes of accepted DOE cases (mesh level 0, same region split). Returns metrics against the predeclared target and `deployable`. |
| GET | `/fieldmodels` | | Field-model summaries (`provenance: ai_field_estimate`, or `reference_pack`) |
| GET | `/fieldmodels/:id/test` | | Held-out test-case predictions stored at training time, for side-by-side comparison with the CFD planes |
| POST | `/fieldmodels/:id/predict` | `{flow_m3_s, opening}` | Predicted pressure planes at 10/50/90 % span. `409` if the model missed its target, `422` if out of distribution. |
| POST | `/studies/optimise` | `{model_id, head_m, objective max_power\|max_efficiency\|min_water_for_power\|balanced, power_target_w?, weights?}` | Study: candidate, engine baseline, deltas with uncertainty, status |
| POST | `/studies/allocate` | `{model_id, gross_head_m, units_available 1–4, objective max_power\|min_water_for_power, total_flow_m3_s?, power_target_w?}` | Study: best allocation, equal-split comparison, best per unit count, assumptions |
| GET | `/studies` | | The 100 most recent studies with decision and verification |
| GET | `/studies/:id` | | Study, plus the live verification verdict once the CFD case finishes |
| POST | `/studies/:id/verify` | | `202`. Queues a CFD case at the candidate. |
| POST | `/studies/:id/decision` | `{decision accepted_for_review\|rejected, note ≥ 3 chars}` | Records the human decision once (`409` if already decided). Nothing is actuated. |
| GET | `/reference` | | The reference-pack index |

## Persistence (migrations 0011, 0012)

- `hydroflow_cases`: worker state is mirrored until the case is terminal, then frozen. `result_object_key` and `fields_object_key` point to MinIO bucket `hydrogrid-hydroflow`.
- `hydroflow_models`: model summary and `deployable` flag for both scalar surrogates (`gpr-…`) and field models (`pod-…`, allowed by migration 0012). The full artefact stays in the worker volume.
- `hydroflow_studies`: request, result, verification and human decision (`decision`, `decision_note`, `decided_by`, `decided_at`).

## Worker endpoints (internal)

`/health`, `/capabilities`, `/cases` (+ `/result`, `/fields`, `/cancel`), `/datasets/generate`, `/datasets/doe`, `/models/train`, `/models`, `/models/:id/predict`, `/fieldmodels/train`, `/fieldmodels`, `/fieldmodels/:id/test`, `/fieldmodels/:id/predict`, `/studies/optimise`, `/studies/allocate`, `/studies/:id`, `/studies/:id/verify`.

The worker has no credentials and no database access. Its state lives in the `hydroflow` volume: cases and `index.json`, models, studies.
