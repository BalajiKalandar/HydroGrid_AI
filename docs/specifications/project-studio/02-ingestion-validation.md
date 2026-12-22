# 02 — Ingestion and six-layer validation

Code: `pds/parse.py` (L1–L4 per file), `pds/bundle.py` (`compile_kit`: L2 required datasets, L3–L6 across datasets) and
`apps/api/src/services/projects.ts` (`ingestFile`, `validateProject`).

## Ingestion flow

1. The API checks the file name (`^[\w .()-]{1,200}$`, no leading dot), that the body is not empty, and that it is at
   most 100 MB.
2. The API stores the original bytes in object storage at `projects/<id>/files/<file_id>`, when storage is configured,
   and records the SHA-256.
3. Intelligence `POST /pds/parse` turns the file into entries. It never executes content and never fills missing values.
4. Each entry with a kit path replaces the project's draft dataset for that path in `project_datasets`. The replaced
   original remains in `project_files`. If one upload supplies the same path twice, that is a `conflict` and neither copy
   is applied.
5. Documents and images (`06_documents/`, `07_inspection/`) are indexed into the project's unverified upload search,
   best effort (see KNOWN_ISSUES for the md/txt gap).

Name resolution (`kit_path`):

- Exact kit path match first, then the basename. `dem.tiff` maps to `01_watershed/dem.tif`.
- Otherwise `pdf`, `md` and `txt` files go to `06_documents/`, and `jpg`, `jpeg` and `png` files go to `07_inspection/`.
- Anything else is rejected.

Tables must be CSV, or a sheet in an XLSX workbook named after the `dataset_id`. The sheets `instructions`, `readme`,
`dictionary` and `lists` are skipped; a sheet with any other unknown name is an L1 warning.

## Layers

Each finding has the shape `{layer, severity, dataset, record, field, message, action}`. At most 5 findings are listed
per field, followed by an "n more" summary.

### L1 — file safety (whole-file rejection or error finding)

ZIP:

- size and the 500-entry limit;
- total uncompressed size of 400 MB;
- compression ratio greater than 100 on entries above 1 MB (bomb);
- unsafe paths: absolute, `..`, `:` or `\`;
- symbolic links (from the Unix mode bits);
- nested `.zip` entries.

A bad entry inside a ZIP becomes an L1 error for that entry. A structural problem rejects the whole ZIP.

XLSX:

- must start with the `PK\x03\x04` signature;
- `vbaProject.bin` present means macros: rejected;
- `xl/externalLinks/` present: rejected;
- the bomb check above;
- at most 60 sheets;
- the workbook is read values-only, and cells containing formulas are an L1 error.

CSV:

- must be UTF-8 without NUL bytes;
- a cell starting with `=` or `@`, or with `+` / `-` followed by a non-number, is an L1 error (formula injection).

File signatures are checked for PDF (`%PDF-`), PNG, JPEG and TIFF (`II*`, `MM*` and BigTIFF). The extension must be on
the allowlist, and empty files are rejected.

### L2 — schema

- missing required column, duplicate column names, unrecognised columns (warning);
- type, enum, range and UTC timestamp failures per cell;
- a JSON-Schema subset for JSON documents: `required`, `const`, `enum`, `type`, `minimum` / `maximum`, `pattern`,
  `minItems` / `maxItems`, `items`;
- in `compile_kit`: a required dataset is missing; `load_shed_order` does not list each category exactly once;
  scenario templates fail the engine `Scenario` model; no scenario is defined.

### L3 — quality

- empty required value: "HydroGrid never substitutes default values";
- duplicate primary key;
- table with no data rows (an error for R datasets);
- missing `elevation_m` for reservoirs, pumps, turbines, tanks, treatment plants and water nodes;
- weather and solar weather not covering 2025-01-01…2025-12-31 (warning);
- timestamps not aligned to whole hours.

### L4 — spatial

GeoJSON:

- must be a FeatureCollection (a single Feature is wrapped);
- a `crs` member other than WGS84 / CRS84 rejects the file;
- the geometry type must be allowed for the dataset;
- geometry must be valid in shapely;
- coordinates must be within the WGS84 range;
- every feature must have a geometry.

GeoTIFF:

- a CRS is required;
- warning when more than 5 % of cells are NoData;
- warning when no NoData value is declared.

Across datasets:

- assets more than about 0.01° outside the study-area polygon are an error (this catches swapped lon/lat);
- a solar block polygon count that differs from the configured block count is a warning.

### L5 — engineering feasibility (in `compile_kit`)

- **Referential integrity** for every `references` column. Orphan assets with no connection are a warning.
- **Reservoirs.**
  - The curve fit `S = k(h − h0)²` must be monotonic, with at least 3 points.
  - A deviation above 5 % is a warning.
  - Storage limits must be ordered: min ≤ normal min ≤ initial ≤ normal max ≤ pumping cutoff ≤ capacity.
- **Turbines.**
  - Minimum flow ≤ maximum flow.
  - Error when the rating exceeds 1.05 × ρgQH·η_t·η_g at rated head and maximum flow.
- **Return pumps.** Warning when ρgQH / (η_p·η_m·η_d) at maximum flow and nominal head exceeds 1.25 × the rating. The
  engine then limits flow by power.
- **Return pump list.** `return_pumping.json` `pump_ids` must equal the return pumps in `pumps.csv`.
- **Inverters.** Warning when AC capacity exceeds DC capacity.
- **Treatment.**
  - Error when design output exceeds plant capacity.
  - Error when municipal demand divided by distribution efficiency exceeds the treatment output.
- **Loads.**
  - Error when a pumping category has power values.
  - Error when peak is below average.
  - A missing load row for any profiled or pumping category is an error.
- **Water nodes.** Every water node except junctions must name a served reservoir, plant, tank or zone.
- **Grid connection.** `grid_connection.bus_id` must be the `grid` bus.
- **Events.** Each event must target the right kind of slot. The allowed pairs are `turbine_trip` → TRB, `pump_trip` →
  PMP, `grid_outage` → GRD, `transformer_outage` → TRF and `pipeline_leak` → MZN.
- **Display-only assets.** An asset of an engine type that is not referenced by its role table gets a warning and is
  shown on the map but not simulated.
- **Hydrology.** Catchment parameters that differ between catchments are a warning, because the lumped T1 hydrology uses
  the area-weighted mean.

### L6 — readiness

- the T1 topology counts (see 01);
- units that must be identical but differ: turbines, pumps, modules, inverters, zones' efficiencies, tank fractions and
  capacities, distribution transformer ratings;
- exactly one pooling bus and one regional bus;
- abstraction only from the lower reservoir;
- an incomplete water transmission network;
- **the count of engine parameters that still need an approved assumption**;
- engine `CaseConfig` preflight, run only when nothing else blocks.

## Assumptions

`compile_kit` builds the engine bundle and lists every remaining `None` leaf, except a short optional list, as a
required assumption `"<file>:<dotted path>"`. A parameter is filled **only** from an entry in `assumption_approvals`, which
is written by `POST /api/projects/:id/assumptions` with a justification and the approving user. Values in the kit's
`assumptions.json` and HG-001 reference values appear only as `suggested_value`, labelled by `suggestion_source`.
Revoking an approval returns the parameter to "required".

## Readiness and reports

A draft is **ready** when all of the following hold:

- no stored parse finding has `error` severity;
- `compile_kit` reports no errors;
- no required assumption remains.

`POST /validate` stores a `validation_reports` row containing:

- `findings`, `required_assumptions` and `summary`;
- per-layer `counts`;
- `inputs_sha256`, the hash of the per-dataset hashes plus the approvals.

Freezing requires a ready report whose `inputs_sha256` matches the current draft (see 03). The web UI marks a report stale
when any dataset changed after it, and re-validates automatically after approving assumptions.
