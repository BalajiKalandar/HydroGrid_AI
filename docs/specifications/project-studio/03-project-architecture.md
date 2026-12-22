# 03 — Project architecture

No new service is added. Projects live in the existing PostgreSQL database (API), parsing and compilation live in
intelligence, and the UI lives in the existing web app. Endpoint details are in
[PROJECT_STUDIO_API.md](../../PROJECT_STUDIO_API.md).

## Data model (migration `0010_project_studio.sql`)

| Table | Purpose |
|---|---|
| `projects` | `project_code` (unique), `name`, `data_mode`, `source` (`builtin`, `upload` or `duplicate`), `builtin`, `status`, `duplicated_from`, `archived_at` |
| `project_files` | Every uploaded original: name, size, SHA-256, object key, status (`accepted`, `rejected` or `partial`), rejection, dataset paths |
| `project_datasets` | Draft workspace: one current normalised dataset per `(project_id, path)` with content (JSONB), row count, hash and parse findings |
| `assumption_approvals` | One approved value per `(project_id, parameter)`, with unit, justification, approver and time |
| `validation_reports` | Each validation run: `inputs_sha256`, `ready`, findings, required assumptions, summary, per-layer counts |
| `project_versions` | Frozen versions: number, label, `normalized_sha256` (draft input hash), `bundle` (JSONB), `bundle_sha256`, approvals, report, dataset hashes, summary, `registry_dataset_version` |
| `simulation_jobs` | Queued, running and finished jobs (see 05) |

Changes to existing tables:

- **`registry_assets`.**
  - The unique key moves from `asset_code` to `(case_id, asset_code)`.
  - `case_id` must match `^[A-Z]{2,4}-[0-9]{3}(/v[0-9]+)?$`.
  - Project versions use the case key `<CODE>/v<n>`.
- **`simulation_runs`.** Adds `project_id` (NOT NULL after backfill) and `version_id`. `case_id` is now the project
  code pattern.
- **Other tables.** `comparisons`, `uploads` and `assistant_conversations` gain a nullable `project_id`.
- **Backfill.** Migration 0010 inserts the built-in HG-001 project and version 1, with `bundle` NULL. Existing HG-001
  runs and comparisons are attached to them without changing their content.

**Immutability.** A trigger on `project_versions` raises "project versions are immutable" on any DELETE, and on any
UPDATE that changes `bundle`, `normalized_sha256`, `approvals`, `version_number` or `project_id`.

## Lifecycle

```
create / duplicate → upload files (draft) → validate (L1–L6) → approve assumptions → validate (ready)
   → freeze version vN (immutable bundle + registry) → jobs (runs / comparisons) → scoped screens and AI
```

Status transitions:

```
draft → uploaded → validating → review_required | validated → (freeze) twin_ready
```

Any upload, dataset removal or approval sets the status back to `uploaded`.

**Built-in HG-001 is read-only.** Every write returns 403, and the project cannot be archived. Duplicating HG-001 ingests
its exported kit (`hg001` package) into a new project, HG-002 if that code is free. The exported assumptions must be
approved before the copy is ready. Duplicating any other project copies its draft datasets and approvals, but not its
versions, runs or jobs.

`data_mode = measured | mixed` is refused (403) while authentication is off, because such data may be confidential.

## Freeze

`freezeVersion` (`services/projects.ts`):

1. Refuse when the draft has blocking parse errors (409).
2. Compute the next version number `n` and recompile the draft with `version_label = v<n>`. The project UUID namespace is
   `uuid5(NAMESPACE_URL, "hydrogrid:project:<CODE>/v<n>")`, so asset UUIDs differ per version. HG-001 keeps its original
   namespace.
3. Refuse with 409 when the draft is not ready, or when no ready validation report has the current `inputs_sha256`.
4. Sync the bundle's `registry.json` to the registry:
   - case `<CODE>/v<n>`, dataset version `<CODE>-v<n>-assets`;
   - geometry stored as EPSG:32643, transformed from the declared engineering CRS when it differs.

   The registry is written **before** the version row, so an immutable version never exists without its assets.
5. Insert the `project_versions` row: the bundle with its hash, the approvals, the dataset hashes and the summary.
6. Set the project status to `twin_ready`.

## Scope isolation

Each data path is scoped as follows:

| Data | How it is scoped |
|---|---|
| Registry, assets, graph | Registry case per version (`HG-001` or `<CODE>/v<n>`). `/api/versions/:id/{assets,graph}` filter by case |
| Runs | `simulation_runs.project_id` / `version_id`. `GET /api/runs` defaults to HG-001 |
| Comparisons | `comparisons.project_id`, set at insert. NULL counts as HG-001 |
| Uploads and upload search | `uploads.project_id`. NULL counts as HG-001 |
| Approved knowledge (RAG) | HG-001 corpus only. Other projects get an empty result, by design |
| Assistant | Project fixed by the run, or by `project_id`. A conversation is bound to one project. Evidence uses that version's graph |
| Engine | Bundle registered with intelligence and selected by the `X-HydroGrid-Bundle` header (see 04) |

**Web scope** (`apps/web/src/store.ts`):

- `projectId` and `versionId` are persisted in `localStorage` (`hydrogrid.scope`) and default to built-in HG-001.
- `setScope()` clears the selected run, step, asset, comparison and any pending AI question, and stops playback.
- Operational screens are wrapped in `NeedsVersion`: when the project has no frozen version, the screen explains why
  instead of showing another project's data.

## Web screens (`apps/web/src/screens/ProjectStudio.tsx`)

| Screen | Content |
|---|---|
| Header `ProjectSelector` and `ScopeCaption` | Project and version dropdowns; the subtitle shows code, data mode and version |
| Projects | List (optionally including archived), create, duplicate, archive or restore, switch |
| Data Workspace | Template and example downloads; drag-and-drop upload with progress; catalogue table with per-dataset status, preview and remove; file history |
| Data Validation | Run validation; per-layer counts; required assumptions with editable value and justification (select all, approve selected); findings filtered by layer; approved assumptions with revoke; freeze version |
| Twin Configuration | Version list (switch), version summary, scenarios, engine configuration excerpt, and the asset identity map (engine slot → project asset ID) |
| Simulation Jobs | New job (scenario, mode, duration, start, compare); job list with cancel and re-run; detail with stage, progress, logs and links to the run or comparison |

For non-built-in versions, the existing run and comparison forms submit jobs and wait for the result (`apps/web/src/api.ts`).
The asset panel shows the project asset ID with the engine slot code beside it. Terrain relief is requested only for
built-in HG-001.
