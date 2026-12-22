# 05 — Simulation jobs and project-scoped intelligence

## Jobs (`apps/api/src/services/jobs.ts`)

Jobs are PostgreSQL rows in `simulation_jobs`. There is no broker and no extra service.

**Creation.** `POST /api/projects/:id/jobs` takes `{version_id, kind: run | comparison, request}`. The request is checked
against `v1.runRequest` or `v1.comparisonRequest`, and the version must belong to the project. The job is created with
`status = queued`.

**Worker.**

- `startJobWorker()` starts with the API process (`index.ts`) and polls every 1.5 s.
- It claims the oldest queued job with `UPDATE … WHERE job_id = (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1)` and executes
  jobs one at a time per process until the queue is empty.
- On start, it marks every job still `running` as `failed` ("API restarted while the job was running; rerun it").

**Stages.** Each stage writes a log line `{at, stage, message}` and a progress value in steps of 1/7.

| # | Stage | What happens |
|---|---|---|
| 1 | `validation` | Loads the frozen version. For a bundle, the scenario must exist in the version's `config/scenarios.json` |
| 2 | `twin_configuration` | `scopedIntelligence()` registers the bundle (`PUT /pds/bundles`) and returns a client that sends `X-HydroGrid-Bundle`. HG-001 uses the unscoped client |
| 3 | `initialization` | Logs the registry dataset version and the number of modes |
| 4 | `hourly_simulation` | One engine call per dispatch mode (one for `run`, the requested `modes` for `comparison`) |
| 5 | `conservation_verification` | Every result must be `status = valid` with `validation.passed`. Logs the maximum absolute residual per balance |
| 6 | `persistence` | `persistRun(…, {projectId, versionId})` per result, atomic per run. Publishes the MQTT event for new runs. For a comparison, `persistComparison(…, projectId)` |
| 7 | `ai_evidence` | Logs that the KPIs, steps, observations and anomalies are available to the project-scoped assistant. On success the job ends with `status = completed`, `progress = 1`, `result_run_ids` and `comparison_id` |

**Status values.** `queued`, `running`, `completed`, `failed` and `cancelled`. There is no `succeeded`; the web uses
`completed`.

**Cancellation.**

- `POST /api/jobs/:id/cancel` cancels a queued job immediately.
- For a running job it sets `cancel_requested`. The worker checks the flag after stages 1–3, after each engine call and
  after stage 5. A cancelled job never reaches persistence, so nothing is published.
- The engine call itself cannot be interrupted.
- Once `persistence` has started, the request is accepted but has no effect, and the job completes.

**Failure.** Any error sets `status = failed` with `error` (upstream detail truncated to 600 characters) and a log line.
A run that fails physical validation fails the job.

**Re-run.** `POST /api/jobs/:id/rerun` queues a new job with the same version and request. Run IDs are deterministic, so
an identical request finds the stored run ("already stored (identical deterministic run)").

**Smoke check (manual, 2026-12-23, HG-003 test project).** The full flow was run end to end through the API:

1. Create the project and upload the ZIP.
2. Validate: 26 required assumptions.
3. Approve the assumptions and validate again: ready.
4. Freeze v1.
5. Submit a 24 h SCN-001 hybrid job.

The job completed. Its maximum conservation residuals:

| Balance | Maximum residual |
|---|---|
| Upper reservoir | 3.9e-9 m³ |
| Lower reservoir | 5.4e-10 m³ |
| System water | 5.2e-9 m³ |
| Supply ledger | 0 |
| Electricity | 1.1e-9 W |

These are calculated balance residuals of a synthetic design, not accuracy figures.

## Project-scoped intelligence

**`POST /api/assistant/ask`** resolves the project:

- from the run in `context`, otherwise from `project_id`, otherwise built-in HG-001;
- the version is the run's version, otherwise the project's latest.

It rejects a run from another project with 409, and a conversation already bound to another project with 409
(`assistant_conversations.project_id`). Intelligence receives `project_id`, `version_id` and `builtin`.

For a non-built-in project, intelligence (`ai/evidence.py`, `ai/knowledge.py`) behaves as follows:

- **Registry evidence** comes from `GET /api/versions/<version_id>/graph`.
- **Inspection evidence** is empty. Inspection imagery exists only for HG-001.
- **Knowledge search** sends `project_id`, and the API returns no results. The approved RAG corpus documents HG-001 only;
  returning nothing is deliberate isolation, not a cross-project fallback. The assistant then answers from run evidence
  and reports the missing knowledge.
- **Run evidence** (KPIs, steps, observations, anomalies, comparisons) is read by run ID, so it is the project's own
  data.

**Upload search** (`/api/uploads/search?project_id=`) and the upload list are per project. Kit documents indexed at
ingest are labelled `uploaded_unverified`, are never approved knowledge, and never override validated parameters.

Statement kinds and provenance are unchanged. Simulation output is `calculated` or `simulated_observation`, detector
output is `detector_inference`, forecasts are `forecast`, and kit data keeps its `data_provenance`
(`synthetic`, `measured`, `estimated` or `derived`). Nothing in Project Studio turns synthetic data into measured data.

## Known gaps

The following are listed in KNOWN_ISSUES:

- The Central AI system prompt and its fallback texts still say "HG-001".
- `POST /api/runs/:id/forecast` and `POST /api/assistant` (B1 assess) do not send the bundle header or project scope.
- The job worker is in-process, and its startup clean-up assumes a single API process.
- Bundles registered with intelligence are in memory only, at most about 32. Only jobs send the bundle header, and each
  job registers its bundle at stage 2. If intelligence restarts between registration and an engine call, that call
  gets 409 `bundle_unknown` and the job fails; re-running it registers the bundle again.
