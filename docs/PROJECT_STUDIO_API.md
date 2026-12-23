# Project Studio API (HG-PDS v1.0)

Project Studio lets the platform hold several independent projects. Each project has a draft data workspace, six-layer
validation, explicitly approved assumptions, immutable frozen versions and asynchronous simulation jobs. HG-001 is the
built-in, read-only project. Specifications: [specifications/project-studio](specifications/project-studio/).
Decision record: [ADR 0013](adr/0013-project-bundles-and-engine-slot-mapping.md).

Sources: `apps/api/src/app.ts`, `apps/api/src/services/{projects,jobs}.ts`, `apps/api/migrations/0010_project_studio.sql`,
`services/intelligence/app/main.py`, `services/intelligence/app/pds/*`.

## Conventions

- **Built-in IDs** (migration 0010): project `6f1c9d2e-0001-5000-8000-000000000001` (HG-001) and version
  `6f1c9d2e-0001-5000-8000-0000000000a1` (v1, `bundle` NULL, so the engine reads `data/synthetic`).
- **Authentication** follows the existing rules. With `AUTH_REQUIRED=true`, GET/HEAD need `viewer` and every other method
  needs `operator`. With authentication off, every route is open. `created_by`, `uploaded_by` and `approved_by` are the
  signed-in username, or `null` when authentication is off.
- **Error bodies.**

  | Source | Status | Body |
  |---|---|---|
  | Project Studio rule (`ProjectError`) | 403, 404, 409 or 422 | `{error: "project", message}` |
  | Zod validation | 400 | `{error: "invalid_request", issues}` |
  | `found()` lookups | 404 | `{error: "not_found", message}` |
  | Body over the `express.raw` limit | 413 | `{error: "too_large"}` |
  | Upstream intelligence error | 422, 502 or 503 | existing mapping (`simulation_rejected_request`, `simulation_failed_validation`, `intelligence_unavailable`) |
- **Common Project Studio errors.**
  - **403 read-only**: any write to the built-in project. This covers files, dataset delete, validate, assumptions,
    versions, PATCH and archive. Message: "The built-in HG-001 project is read-only; duplicate it to edit".
  - **409 archived**: a write to an archived project.
  - **404**: unknown project or version.
- **Serialisation.** File ingest, validation and freeze run one at a time per project (`serialised("project:<id>")`).
  Duplication runs one at a time globally. Both queues are in-process, so this assumes one API process.

## Catalogue and packages

| Method | Path | Notes |
|---|---|---|
| GET | `/api/pds/catalogue` | HG-PDS catalogue, proxied from intelligence and cached for the life of the API process. Body: `{schema_version, kit_root, provenance, asset_types, datasets[58], topology_limits, limits, validation_layers}` |
| GET | `/api/pds/packages/:kind` | Binary download with `content-type` and `content-disposition` passed through from intelligence. `kind` is one of `blank`, `hg001`, `hg003`, `invalid`, `xlsx`, `xlsx-hg001` or `dictionary`. Any other value returns 400 |

The packages are:

| `kind` | Content |
|---|---|
| `blank` | Empty kit ZIP with the data dictionary and a blank XLSX workbook |
| `hg001` | The built-in configuration exported as a kit |
| `hg003` | A second synthetic design derived from HG-001 |
| `invalid` | Deliberately invalid fixtures for testing |
| `xlsx` | Blank tabular workbook |
| `xlsx-hg001` | Tabular workbook filled with HG-001 values |
| `dictionary` | Data dictionary as Markdown |

## Projects

| Method | Path | Body / query | Response | Errors |
|---|---|---|---|---|
| GET | `/api/projects` | `?archived=true` includes archived projects | Array of project rows plus `latest_version_id`, `latest_version`, `latest_version_label`, `dataset_count`, `latest_run`, `latest_validation {ready, counts, created_at}`. Built-in first | — |
| POST | `/api/projects` | strict `{project_code? (^[A-Z]{2,4}-\d{3}$), name (1–120), description? (≤2000), data_mode = synthetic\|measured\|mixed (default synthetic)}` | 201 + project detail. Without a `project_code` the next free `HG-nnn` from HG-002 is used | 403 measured/mixed while authentication is off; 409 "Project code … already exists" |
| GET | `/api/projects/:projectId` | — | Project row + `versions[]` (with `run_count`), `datasets[]` (no content; `meta` for non-JSON formats), `files[]` (newest 200), `approvals[]`, `latest_validation` (full report) | 404 |
| PATCH | `/api/projects/:projectId` | strict `{name?, description?}` | Project detail | 403 built-in, 404 |
| POST | `/api/projects/:projectId/duplicate` | strict `{project_code?, name?}` | 201 + new project detail (`source = duplicate`, `duplicated_from`). Built-in source: the `hg001` package is ingested as a ZIP upload and no approvals are copied. Other sources: draft datasets and approvals are copied; versions, runs and jobs are not | 404, 409 code exists |
| POST | `/api/projects/:projectId/archive` | strict `{archived = true}`; `false` restores the project | Project detail | 403 built-in, 404 |
| DELETE | `/api/projects/:projectId?confirm=<project_code>` | Permanent. Removes the project with its runs, comparisons, jobs, frozen versions and their registry rows, reports, approvals, datasets, files, scoped knowledge uploads and conversations, and the stored originals (migration 0013 lets the version trigger allow this delete only inside that transaction) | `{project_code, deleted}` counts | 403 built-in, 400 wrong confirm, 409 queued/running job, 404 |

Project `status` values: `draft`, `uploaded`, `validating`, `review_required`, `validated` and `twin_ready`. Any upload,
dataset removal or approval moves the project back to `uploaded`.

## Draft workspace

### `POST /api/projects/:projectId/files?filename=<name>`

The body is the raw file (any content type), at most 100 MB. The original file is stored in object storage under
`projects/<id>/files/<file_id>` when storage is configured. Its SHA-256 is recorded in `project_files`. Intelligence then
parses it (L1–L4), and each matching dataset replaces the draft row for its kit path.

- **201, accepted**: `{file_id, status: "accepted", datasets: [{path, source, rows, errors, warnings, status}],
  unmatched: [{source, findings}], documents_indexed}`. Each entry in `datasets` has one of three statuses:
  - `applied`: stored as the current draft dataset.
  - `conflict`: one upload supplied the same path twice (for example a CSV and an XLSX sheet), so neither copy is applied.
  - `rejected`: a ZIP entry failed L1.

  The `project_files.status` row and the response `status` are `partial` when there are conflicts or unmatched entries.
- **422, rejected**: `{file_id, status: "rejected", rejection, datasets: []}` when intelligence rejects the whole file at
  L1. The file is still recorded with `status = rejected` (so the reason stays visible in the file list), and no
  dataset changes. The body has the same shape as a 201, so clients can show it the same way.
- **422 `{error: "project"}`**: unsupported file name (`^[\w .()-]{1,200}$`, no leading dot), empty body, more than
  100 MB, or the intelligence build has no HG-PDS support.
- **413**: the body exceeds the `express.raw` limit. **403** for the built-in project, **409** for an archived project.
- Documents and images in `06_documents/` and `07_inspection/` are copied into the existing upload store with the
  project's `project_id` and indexed for `/api/uploads/search`, best effort. This only happens when object storage is
  configured, and only for types that upload service accepts (PDF, PNG, JPEG, CSV, JSON). `.md` and `.txt` are renamed to
  `.txt` and then refused there. See KNOWN_ISSUES.

### Other workspace routes

| Method | Path | Body / query | Response | Errors |
|---|---|---|---|---|
| GET | `/api/projects/:projectId/datasets/preview` | `path` (kit path), `limit` 1–500 (default 50) | `{path, source, format, row_count, findings, updated_at, preview}`. `preview` is the first `limit` records for tables, otherwise the stored content | 404 |
| DELETE | `/api/projects/:projectId/datasets` | `?path=` | 204. The original file stays in `project_files` | 403, 404, 409 |

## Validation and assumptions

| Method | Path | Body / query | Response | Errors |
|---|---|---|---|---|
| POST | `/api/projects/:projectId/validate` | — | `{report_id, ready, findings[], required_assumptions[], summary, counts}`. The report is stored in `validation_reports` with `inputs_sha256` (hash of dataset hashes plus approvals). `counts` is `{L1…L6: {errors, warnings}}`. Status becomes `validated` or `review_required` | 403, 409, 422 "Upload datasets before validating" |
| POST | `/api/projects/:projectId/assumptions` | strict `{items: [{parameter (3–200), value (number \| boolean \| string ≤500 \| number[] ≤400), unit? (≤40), justification (3–1000)}] (1–200)}` | Project detail. Upsert per `(project_id, parameter)` with `approved_by` and `approved_at` | 403, 404, 409 |
| DELETE | `/api/projects/:projectId/assumptions` | `?parameter=` | 204 (also when nothing was stored) | 403, 404, 409 |

Each finding has the shape `{layer: L1–L6, severity: error|warning|info, dataset, record, field, message, action}`.

Each required assumption has the shape `{parameter: "<engine file>:<dotted path>", file, path, suggested_value,
suggestion_source, unit, justification}`. `suggestion_source` is either `kit assumptions.json` or
`HG-001 reference value (not applied unless approved)`. A value is applied only after it is approved.

## Versions

### `POST /api/projects/:projectId/versions`

Body: strict `{label? (1–40)}`. Response: 201 `{version_id, version_number, bundle_sha256, summary}`.

The freeze runs in four steps:

1. The current draft is recompiled with version label `v<n>`.
2. The registry is synced as case `<CODE>/v<n>`, with dataset version `<CODE>-v<n>-assets`.
3. The `project_versions` row is inserted. A database trigger then rejects any UPDATE of the bundle, hash, approvals,
   number or project, and rejects every DELETE.
4. The project status becomes `twin_ready`.

Errors:

- **409**: any of the following.
  - Blocking L1–L3 file findings remain.
  - "Not ready: n blocking findings, m assumptions awaiting approval".
  - No ready validation report matches the current `inputs_sha256`. This happens when the inputs changed after the last
    successful validation.
- **422**: the compiled bundle has no registry.
- **403**: built-in project. **409**: archived project.

### Read routes

| Method | Path | Response |
|---|---|---|
| GET | `/api/versions/:versionId` | `{version_id, project_id, project_code, builtin, version_number, label, normalized_sha256, bundle_sha256, approvals, summary, dataset_hashes, created_by, created_at, registry_case, source_ids, configuration}`. `registry_case` is `HG-001` or `<CODE>/v<n>`. `source_ids` maps engine slot codes to project asset IDs and is `{}` for HG-001. `configuration` is `null` for HG-001, otherwise `{case, dispatch, geography, service_storage}` from the bundle |
| GET | `/api/versions/:versionId/scenarios` | Scenario templates from the bundle; HG-001 gets them from the engine |
| GET | `/api/versions/:versionId/assets?phase=1–4` | GeoJSON FeatureCollection (EPSG:4326) of that version's registry case |
| GET | `/api/versions/:versionId/graph` | `{assets[] (with source_asset_id), connections[]}` for that registry case |

All return 404 for an unknown version.

## Simulation jobs

| Method | Path | Body | Response | Errors |
|---|---|---|---|---|
| POST | `/api/projects/:projectId/jobs` | strict `{version_id, kind = run\|comparison, request}`. `request` must match `v1.runRequest` or `v1.comparisonRequest` | 202 + job row (`status: queued`) | 400 invalid request; 404 when the version does not belong to the project |
| GET | `/api/projects/:projectId/jobs` | — | Newest 50 jobs, without `logs`, with `log_count` | — |
| GET | `/api/jobs/:jobId` | — | Full job row including `logs[] {at, stage, message}` | 404 |
| POST | `/api/jobs/:jobId/cancel` | — | Job row. A queued job becomes `cancelled` immediately. A running job gets `cancel_requested = true` and stops at the next stage boundary before persistence | 409 "Job is not queued or running" |
| POST | `/api/jobs/:jobId/rerun` | — | 202 + a new queued job with the same version and request | 404 |

Jobs are allowed on the built-in project too: its version has no bundle, so the engine uses `data/synthetic`.

- **Job row fields**: `job_id`, `project_id`, `version_id`, `kind`, `request`, `status`, `stage`, `progress` (0–1),
  `error`, `result_run_ids`, `comparison_id`, `cancel_requested`, `created_by`, `created_at`, `started_at`,
  `finished_at`.
- **Status** is one of `queued`, `running`, `completed`, `failed` or `cancelled`.
- **Stages**, in order: `validation`, `twin_configuration`, `initialization`, `hourly_simulation`,
  `conservation_verification`, `persistence`, `ai_evidence`, then `completed` or `cancelled`. Behaviour is described in
  [05-jobs-intelligence.md](specifications/project-studio/05-jobs-intelligence.md).

## Existing routes with project scope

| Route | Project parameter | Behaviour |
|---|---|---|
| `GET /api/runs` | `project_id?`, `version_id?` | Filters by `project_id`, defaulting to HG-001. `version_id` narrows further. Rows add `case_id`, `project_id` and `version_id` |
| `GET /api/comparisons` | `project_id?` | `COALESCE(comparisons.project_id, HG-001) = project_id`, defaulting to HG-001. Job comparisons store their project at insert |
| `POST /api/uploads` | `project_id?` (default HG-001) | Sets `uploads.project_id` after storing |
| `GET /api/uploads`, `GET /api/uploads/search` | `project_id?` (default HG-001) | Only that project's uploads. Uploads with a NULL project count as HG-001 |
| `GET /api/knowledge/search` | `project_id?` | Any project other than HG-001 gets `{results: [], embedding_model: "none", untrusted_content: true, note}`, because the approved corpus documents HG-001 only |
| `POST /api/assistant/ask` | `project_id?` (default HG-001) | See below |

How `POST /api/assistant/ask` resolves its scope:

- A run in `context` fixes the project. If `project_id` names a different project, the request fails with **409** "The
  selected run belongs to another project".
- A conversation is bound to the first project it is used with. A later turn from another project fails with **409**
  "This conversation belongs to another project".
- **404** when the project does not exist.
- The version is the run's version, otherwise the project's latest version. A non-built-in project without a frozen
  version fails with **409** "This project has no frozen twin version yet".
- Intelligence receives `project_id`, `version_id` and `builtin`.

`GET /api/runs/:id/*` is addressed by run ID and is not project-filtered. `POST /api/runs/:id/forecast` uses the run's
version bundle (same request and response as for HG-001). `POST /api/assistant` (B1 assess) also runs in the run's
version bundle: its what-if simulation uses the project's plant, and dependency tracing reads that version's registry
graph. There are no inspection images for projects.

### Version report

`GET /api/versions/:versionId/report?format=json|csv|html` (default `json`); **404** for an unknown version. Read from
stored rows only:

- project and data mode, version hashes and compile summary
- the frozen approved assumptions with who approved them
- the validation report (counts plus warnings and errors)
- every run of the version with conservation status and KPIs

`csv` has one row per run (energy in MWh) and is an attachment, with formula-leading cells quoted against CSV
injection. `html` is a self-contained page under a strict CSP; use the browser's print dialog to save it as PDF. Every
run value is labelled simulated, and forecasts and AI answers are not included. `POST /api/runs` and `POST /api/comparisons` still run synchronously against built-in HG-001 only. The
web client submits jobs for other projects.

## Internal intelligence endpoints (`services/intelligence/app/main.py`)

These are called only by the API, inside the compose network.

| Method | Path | Body | Response | Errors |
|---|---|---|---|---|
| GET | `/pds/catalogue` | — | Catalogue (see `pds/catalogue.py`) | — |
| POST | `/pds/parse?filename=` | Raw bytes | `{entries: [{path, source, format, records? \| document? \| meta?, findings[], content_b64?}]}`. `content_b64` is set for documents and images up to 20 MB | 422 `{detail: {rejected: "<reason>"}}` on L1 rejection or an unreadable file |
| POST | `/pds/compile` | `{project_code (^[A-Z]{2,4}-\d{3}$), version_label = "draft", datasets: {path: {records \| document \| meta}}, approvals: {parameter: value}}` (extra keys forbidden) | `{bundle, findings, required_assumptions, slots, ready, summary}` | 422 on a schema error |
| PUT | `/pds/bundles` | Compiled bundle JSON | `{bundle_sha256}`. Held in process memory, keyed by `__bundle_sha256__`. Once more than 32 bundles are held, the oldest is dropped | 422 "bundle hash missing" |
| GET | `/pds/packages/{kind}` | — | File download (kinds as above) | 404 unknown package |
| POST | `/assistant/ask` | Adds `project_id?`, `version_id?`, `builtin = true` | When `builtin` is false, registry evidence comes from `/api/versions/<version_id>/graph`, inspection imagery is empty, and knowledge search sends `project_id` | — |

### Bundle header

The header is `X-HydroGrid-Bundle: <bundle_sha256>`.

- **Effect.** The `BundleScope` ASGI middleware sets the `config._BUNDLE` ContextVar for that request.
  `read_config()` then serves files from the registered bundle instead of `data/synthetic`. Requests without the header
  use built-in HG-001.
- **Unknown hash.** If the hash is not registered (never registered, evicted, or lost on an intelligence restart), the
  middleware answers **409 `{detail: "bundle_unknown"}`** for any route.
- **API behaviour.** The API registers the bundle (`PUT /pds/bundles`) at the `twin_configuration` stage of every job and
  then sends the header only on that job's engine calls (`intelligenceClient(..., scope)` via `forBundle`).
- **Error mapping.** A 409 from intelligence reaches the API as an `UpstreamError` and is mapped to 503
  `intelligence_unavailable`. Inside a job it marks the job `failed`.
