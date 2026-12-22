# 04 — Engine generalisation

The engine code is unchanged in structure. It still reads its configuration through `config.read_config()`, and the
built-in HG-001 case still reads `data/synthetic/`. A project runs the same engine on a **compiled bundle**: the same
engine files, generated from the kit.

## Bundle

`compile_kit()` (`pds/bundle.py`) produces `{file name: document}` for these engine files:

- `case.json`, `geography.json`;
- `config/demand.json`, `config/dispatch.json`, `config/electrical_network.json`, `config/hydrology.json`,
  `config/scenarios.json`, `config/telemetry.json`, `config/water_network.json`, `config/weather.json`.

It adds three more entries:

- `registry.json`: `{assets, connections, sensors, source_ids}`;
- `manifest.json`: per-file canonical SHA-256 hashes;
- `__bundle_sha256__`: the hash of those file hashes, which is the bundle identity.

How each engine file is built:

| Engine file | Built from |
|---|---|
| `case.json` | Reservoirs and fitted curves, initial conditions, turbines and penstock, solar modules and inverters, return pumps and `return_pumping.json`, buses, transformers and grid connection, demand zones, water demand mean flows, treatment plants, service tanks, seasonal targets. `case_id` = project code; `seed` from `simulation_config.json` |
| `config/hydrology.json` | Area-weighted means of `catchment_parameters.csv` |
| `config/weather.json` | `weather.csv` summarised to **monthly rainfall climatology**, sub-catchment rain factors and annual reference ET; `year` 2025 |
| `config/demand.json` | `electrical_loads.csv` average, peak and peak hour per category |
| `config/water_network.json` | Water nodes, pipes, service tanks, water demand shares |
| `config/electrical_network.json` | Buses, lines and transformers (used only by optional AC verification) |
| `config/scenarios.json` | `scenarios.json` + `events.csv`, with event targets mapped to slot codes |
| `geography.json` | Manifest CRS, datum and timezone; study-area extent; DEM resolution and range; catchment areas; per-version UUID namespace |

Method settings are copied from HG-001 into every bundle:

- `config/dispatch.json` base (mode rules, head evaluation, lookahead), with the kit's hybrid band, load-shed order and
  peak hours overlaid;
- `config/telemetry.json`;
- the weather `climate_multipliers`, `solar_model` and `warmup_years`;
- the solver blocks, the tie switch and the event offsets.

These copies are engine method parameters, not site data. Every site value comes from the kit or from an approved
assumption.

## Request scoping

- `config.py` holds a `ContextVar` `_BUNDLE`. While it is set, `read_config(name)` returns a deep copy of
  `bundle[name]`, or raises `FileNotFoundError` when that file is not in the bundle. `bundle_key()` returns `HG-001` or
  the bundle hash.
- `main.py` registers the `BundleScope` middleware. On a request with `X-HydroGrid-Bundle: <sha>` it sets the ContextVar
  from the in-memory `_BUNDLES` registry, or answers 409 `bundle_unknown`. The API registers bundles through
  `PUT /pds/bundles` (see 05).
- Derived caches are keyed per bundle:
  - `simulation/inputs.annual_forcing()` keeps HG-001 plus up to 3 recent bundles.
  - `registry.identity()` caches the namespace per bundle.
  - `registry.registry()` returns the bundle's `registry.json` when a bundle is active.
- `forcing.py` now reads the weather seed and the solar tilt and azimuth from configuration, and sizes the hydrology state
  by the number of sub-catchments, which was fixed at 5 before.
- Contracts were relaxed:
  - `case_id` follows the project code pattern, and `scenario_id` follows `SCN-nnn`;
  - asset `horizontal_crs` and `vertical_datum_id` are free.
  - Asset codes keep the `HG001-P{phase}-{SLOT}` pattern; see below.

## Engine slot mapping

The engine addresses equipment by fixed slot codes: `RES001` (upper reservoir), `RES002` (lower reservoir),
`TRB001`–`002`, `PMP001`–`002`, `FPV001`–`010`, `TRF001`–`003`, `GRD001`, `WTP001`, `ITP001`, `STP001`, `ETP001`,
`MZN001`–`004`, `IND001`, `AZN001`–`005`, `SRV001`–`005`, `BUS001` (pooling), `BUS002` (regional), and others.

`resolve_slots()` assigns each project asset ID to a slot from its role table, in sorted ID order:

- reservoirs by role;
- turbines, solar blocks, transformers (main first), return pumps, treatment plants by role, zones by category, and tanks
  by zone;
- every other asset by type prefix, for display only.

The registry keeps the engine-internal code `HG001-P{phase}-{SLOT}` as `asset_code`. The project ID is kept two ways:

- in each asset's `design_parameters.source_asset_id`;
- in `registry.json` `source_ids` (`{engine code: project asset ID}`).

The API exposes `source_ids` on `GET /api/versions/:id`, and the version graph carries `source_asset_id`. The UI shows the
project ID first, with the slot code beside it. See [ADR 0013](../../adr/0013-project-bundles-and-engine-slot-mapping.md).

## Round-trip check (HG-001 → kit → HG-002)

`export_hg001()` writes the built-in configuration as a kit. Values that have no kit column become
`assumptions.json` entries.

Duplicating HG-001 re-imports that kit as HG-002. After the exported assumptions were approved:

- validation was ready with 0 required assumptions;
- a 24 h SCN-001 hybrid run matched HG-001 with a maximum relative step difference of 1.98e-9.

Run IDs differ because the case differs. This was verified manually on 2026-12-23; no automated test exists yet (see 06).

## Limitations (v1.0)

- **T1 topology only** (see 01).
- **Hourly weather is still synthetic.** `forcing.py` regenerates hourly weather for the 2025 calendar from the monthly
  rainfall climatology, using the kit seed. The kit's hourly rainfall sequence and air temperature are therefore not
  reproduced; only monthly totals, sub-catchment factors and annual ET carry over.
- **Solar irradiance** comes from the pvlib clear-sky model at the project anchor. `solar_weather.csv` is validated but
  not used.
- **Demand profiles.** Electrical demand uses the daily raised-cosine profile from average, peak and peak hour. Peak hours
  are interpreted in IST (UTC+5:30), and `demand.json` keeps `display_timezone: Asia/Kolkata` whatever the manifest
  timezone. `electrical_demand.csv` hourly values are validated only. Water demand uses mean flows per category from
  `water_demand.csv`.
- **Calendar.** Only the 2025 calendar is simulated (`weather_year` const 2025).
- **`case.json` provenance** stays `synthetic_assumed` (engine contract) even for measured kits. Asset provenance follows
  each row's `data_provenance`.
- **Run IDs changed** for HG-001 too: the code hash covers `forcing.py`, which changed. The demo must be re-seeded.
