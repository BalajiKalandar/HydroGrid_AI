# HG-PDS optional extension `09_hydrodynamics/` (schema hg-pds-hydro 0.1)

Status: **schemas defined; import not enabled.** A data kit may contain this folder. The parser recognises it and reports one info finding, and never reads, stores or executes the files. Projects without it continue on the baseline turbine model. The built-in HydroFlow reference lab (HG-SYN-F1, see HYDROFLOW_SPECIFICATION) is separate from any project-specific turbine.

Enabling import needs, in order:
1. a sandboxed CAD (STEP) parser in the optional worker, with time and memory limits;
2. geometry validity and topology checks;
3. mapping to project, version and asset IDs, with SI units and a declared local coordinate transform;
4. owner approval of source and licence;
5. a compatibility check before any surrogate is reused on another geometry.

User-supplied solver dictionaries or scripts are never accepted. CFD settings come only from the allowlisted keys below.

## Files

| Path | Required | Format |
|---|---|---|
| `geometry/runner.step` | yes, for CFD | ISO 10303-21, metres, runner axis = +z, origin on the axis at the distributor centreline |
| `geometry/guide_vanes.step`, `geometry/penstock.step`, `geometry/draft_tube.step` | optional | as above |
| `turbine_parameters.json` | yes | schema below |
| `boundary_conditions.json` | yes | schema below |
| `operating_envelope.csv` | yes | schema below |
| `mesh_config.json`, `cfd_config.json` | optional | allowlisted keys only |
| `performance_curves.csv` | optional | measured or manufacturer curves (experimental reference) |
| `optimization_constraints.json` | optional | schema below |
| `provenance.json` | yes | schema below |

## Schemas (JSON Schema 2020-12, abbreviated)

The tables below are **draft standards guidance**: the ranges are sanity limits, not acceptance values.

`turbine_parameters.json`

```json
{"type": "object", "additionalProperties": false,
 "required": ["schema_version", "asset_code", "turbine_type", "blades", "speed_rpm", "rated_power_w", "runner_outlet_diameter_m"],
 "properties": {
  "schema_version": {"const": "hg-pds-hydro-0.1"},
  "asset_code": {"type": "string", "pattern": "^[A-Z0-9-]{3,40}$"},
  "turbine_type": {"enum": ["francis"]},
  "blades": {"type": "integer", "minimum": 5, "maximum": 25},
  "speed_rpm": {"type": "number", "exclusiveMinimum": 0, "maximum": 1500},
  "poles": {"type": "integer", "minimum": 2},
  "rated_power_w": {"type": "number", "exclusiveMinimum": 0},
  "runner_inlet_diameter_m": {"type": "number", "exclusiveMinimum": 0},
  "runner_outlet_diameter_m": {"type": "number", "exclusiveMinimum": 0},
  "distributor_height_m": {"type": "number", "exclusiveMinimum": 0},
  "guide_vanes": {"type": "integer", "minimum": 8, "maximum": 40}}}
```

`boundary_conditions.json`

```json
{"type": "object", "additionalProperties": false, "required": ["schema_version", "water_temperature_c", "tailwater_elevation_m", "runner_submergence_m"],
 "properties": {"schema_version": {"const": "hg-pds-hydro-0.1"},
  "water_temperature_c": {"type": "number", "minimum": 0, "maximum": 40},
  "tailwater_elevation_m": {"type": "number"}, "runner_submergence_m": {"type": "number"},
  "guide_vane_calibration": {"type": "array", "items": {"type": "array", "prefixItems": [{"type": "number", "minimum": 0, "maximum": 1}, {"type": "number", "minimum": 0, "maximum": 90}]},
   "description": "[opening fraction, absolute flow angle from tangential in degrees], measured or manufacturer"}}}
```

`operating_envelope.csv` uses the columns `flow_m3_s, net_head_m_min, net_head_m_max, opening_min, opening_max, allowed` (bool). Rows tile the allowed region; anything not listed is forbidden.

`mesh_config.json` / `cfd_config.json`: the only keys allowed are `mesh_level` (0–2), `iterations` (600–4000), `turbulence_model` (`kOmegaSST`) and `inlet_turbulence_intensity` (0.01–0.05). Unknown keys reject the file.

`optimization_constraints.json`: `min_stable_flow_m3_s`, `max_flow_m3_s`, `rated_power_w`, `cavitation_margin_pa_min`, `forbidden_zones` (list of polygons in (Q, opening)).

`performance_curves.csv` uses the columns `flow_m3_s, net_head_m, efficiency, power_w, source` (`measured` / `manufacturer`), and is shown with the **experimental reference** badge.

`provenance.json`

```json
{"type": "object", "required": ["schema_version", "source", "licence", "approved_by", "approved_at", "coordinate_transform"],
 "properties": {"schema_version": {"const": "hg-pds-hydro-0.1"}, "source": {"type": "string"}, "licence": {"type": "string"},
  "approved_by": {"type": "string"}, "approved_at": {"type": "string", "format": "date-time"},
  "coordinate_transform": {"type": "object", "description": "4x4 row-major matrix from CAD coordinates to the project local frame (metres)"},
  "confidentiality": {"enum": ["public", "internal", "restricted"]}}}
```

Restricted geometry stays in the project's object storage and is never copied into the reference pack, logs or Central AI answers.
