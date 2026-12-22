# 01 — HG-PDS v1.0 data specification

The machine-readable source of truth is `services/intelligence/app/pds/catalogue.py`, served at `GET /pds/catalogue`
(intelligence) and `GET /api/pds/catalogue` (API). The data dictionary
(`GET /api/pds/packages/dictionary`) is generated from it by `pds/kits.py:data_dictionary()`. When this page and the code
disagree, the code is authoritative.

## Kit layout

- **Schema version** `1.0.0`. **Kit root folder** `HydroGrid_Project_Data_Kit_v1/`. Uploads may include or omit the root
  folder.
- **Folders**:

  | Folder | Content |
  |---|---|
  | `00_common` | Registry, connections, study area, sensors, assumptions |
  | `01_watershed` | Watershed data |
  | `02_generation` | Generation data |
  | `03_electrical` | Electrical network data |
  | `04_water_distribution` | Water distribution data |
  | `05_telemetry` | Measured observations |
  | `06_documents` | Documents |
  | `07_inspection` | Inspection images |
  | `08_simulation` | Simulation settings |

  `manifest.json` and `README.md` sit at the root.
- **Units**: SI base units (W, VA, V, m, m², m³, m³/s, m³/d, s). Efficiencies are fractions in the range 0–1.
- **Timestamps**: ISO 8601 UTC (`Z` or `+00:00`); any other offset is rejected.
- **Empty cells** are explicit nulls. HydroGrid never substitutes a default value.
- **`data_provenance`** is one of `synthetic`, `measured`, `estimated` or `derived`. The manifest `data_mode` is one of
  `synthetic`, `measured` or `mixed`.

## Catalogue

The catalogue holds **58 datasets**:

| Breakdown | Counts |
|---|---|
| Requirement | R 35, C 13, O 10 |
| Format | table 40, json 8, geojson 8, markdown 1, geotiff 1 |
| Phase | 0 common: 18 · 1 watershed: 9 · 2 generation: 10 · 3 electrical: 9 · 4 water: 12 |

Requirement codes:

- **R**: required. L2 reports a missing R dataset as an error.
- **C**: conditional. The rule is in the dataset's `condition`.
- **O**: optional.

Column `required` is `true`, `false` or `'conditional'`; a conditional column has its rule in the column's `condition`.

Each dataset entry carries:

- `dataset_id`, `path`, `phase_id`, `requirement`, `format`, `description`;
- `columns[]`, each with `name`, `type` (`string`, `number`, `integer`, `enum`, `timestamp` or `boolean`), `unit`,
  `required`, `minimum` / `exclusive_minimum` / `maximum`, `enum`, `references`, `example` and `condition`;
- `primary_key`, allowed `geometry` types, `time_series`, `engine_use` and, for JSON documents, `json_schema`.

`asset_types` (29 types) maps each `asset_type` to its phase and its engine role. A null role marks a type as descriptive
only (for example `dam`, `substation` or `switchgear`).

Key datasets, by how the engine uses them:

| Use | Datasets |
|---|---|
| Identity | `manifest.json`: `project_code` `^[A-Z]{2,4}-\d{3}$`, `geographic_crs` = EPSG:4326, `engineering_crs` `EPSG:nnnn(n)`, `simulation_step_seconds` = 3600 |
| Registry | `00_common/assets.csv`, `connections.csv`, `study_area.geojson`; optional `sensors.csv`, `monitoring_stations.csv` |
| Hydrology | `catchment_parameters.csv`, `weather.csv`, `reservoirs.csv`, `reservoir_curves.csv` (≥3 points, strictly increasing) |
| Generation | `turbines.csv`, `penstocks.csv`, `solar_modules.csv`, `inverters.csv`, `solar_blocks.geojson` |
| Electrical | `buses.csv` (`bus_role`: grid / pooling / regional / distribution / terminal), `transformers.csv`, `transmission_lines.csv`, `electrical_loads.csv`, `grid_connection.json` |
| Water | `water_nodes.csv`, `pipes.csv` (Hazen-Williams), `pumps.csv`, `treatment_plants.csv`, `service_tanks.csv`, `demand_zones.csv`, `water_demand.csv`, `return_pumping.json` |
| Simulation | `simulation_config.json` (`default_duration_hours` 1–72, `weather_year` const 2025), `initial_conditions.json`, `dispatch_config.json`, `scenarios.json` (`SCN-nnn`), `events.csv` |
| Assumptions | `00_common/assumptions.json`: `[{parameter, value, unit, justification, approved?, version?}]`. Values here are proposals only (see 02) |

Electrical loads in the categories `return_pump`, `water_distribution_pumping` and `irrigation_pumping` must leave their
power columns empty, because the engine computes that power from flow and lift. Filling them is an L5 error.

### Validated but not used by the engine

The following datasets are validated but do not drive the engine in v1.0 (see 04):

- `solar_weather.csv`, `electrical_demand.csv`, `reservoir_inflow.csv`, `historical_reservoir_levels.csv`;
- the telemetry and history files;
- `turbine_efficiency.csv` and `pump_curves.csv`.

## Topology limits (T1)

`TOPOLOGY_LIMITS` lists the only tested configuration. Anything else is rejected at L6 and never adapted.

| Element | Supported |
|---|---|
| Reservoirs | exactly 1 `upper` + 1 `lower` |
| Turbines | exactly 2 (identical ratings, flows, heads and efficiencies, otherwise L6) |
| Return pumps (`pump_category = return`) | exactly 2 (identical) |
| FPV blocks | 1–10 |
| Transformers | 1 `main` + 2 `distribution` |
| Demand zones | 4 municipal, 1 industrial, 1–5 agricultural |
| Treatment plants | exactly one each of `municipal_water`, `industrial_water`, `municipal_wastewater`, `industrial_wastewater` |

`resolve_slots` and the compile step add further T1 rules:

- exactly one `pooling` and one `regional` bus;
- service tanks: either none or 4 municipal (one per municipal zone), plus at most 1 industrial;
- water abstraction only from the lower reservoir;
- every treatment plant and service tank reachable by a pipe to its inlet node.

## Upload limits (`LIMITS`)

| Limit | Value |
|---|---|
| Single file | 50 MB |
| ZIP | 100 MB, at most 500 entries, at most 400 MB uncompressed, per-entry compression ratio ≤ 100 for entries above 1 MB |
| Table rows | 500 000 per dataset |
| XLSX sheets | 60 |
| Extensions | csv, xlsx, json, geojson, tif, tiff, pdf, md, txt, jpg, jpeg, png, zip |

The API also caps the request body at 100 MB (`MAX_PROJECT_UPLOAD`).

## Kits and templates (`pds/kits.py`)

| Package | Content |
|---|---|
| `blank` | Every dataset empty (tables with headers only), `README.md`, `data_dictionary.md` and `HydroGrid_tables.xlsx` |
| `xlsx` / `xlsx-hg001` | An `Instructions` sheet plus one sheet per table dataset, named by `dataset_id`. Header comments give unit and rules; enum columns have dropdowns. The workbook normalises exactly like the equivalent CSVs |
| `hg001` | `export_hg001()`: the built-in configuration as a kit. Values without a kit column are written to `assumptions.json` with `approved: false` |
| `hg003` | `hg003_kit()`: a second synthetic design derived from the HG-001 export (see below) |
| `invalid` | Deliberately invalid fixtures, one per layer (see 06) |
| `dictionary` | The data dictionary as Markdown |

`hg003_kit()` derives HG-003 from the HG-001 export:

- **Equipment.** FPV blocks 7–10 and agricultural zones 4–5 are removed. Areas, capacities and ratings are scaled to
  `HG003_TARGETS`:

  | Element | Target |
  |---|---|
  | Catchment | 90 km² |
  | Reservoirs (upper / lower) | 45 / 6 MCM |
  | Hydro | 2 × 4 MW |
  | FPV | 6 blocks (6 MWp DC) |
  | Return pumps | 2 × 3 MW |
  | Main transformer | 20 MVA |
  | Population | 30 000 |
- **Geometry.** Coordinates are shifted and scaled, elevations are lowered by 120 m, and the DEM is shifted to match.
- **Identity.** Every ID is renamed (`HG001-…` → `H3-…`).
- **Assumptions** are re-labelled and left unapproved.
- **Status.** All values are synthetic provisional targets, not an engineering design.
