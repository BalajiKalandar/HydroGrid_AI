# ADR 0013: Project bundles and engine slot mapping

Date: 2026-12-23. Status: accepted (Project Studio HG-PDS v1.0, authorised by the owner). Preserves
[ADR 0001](0001-preserve-v2-service-boundaries.md): no new service. Extends
[ADR 0005](0005-approved-contract-and-legacy-migration.md) and [ADR 0007](0007-m3-api-persistence-and-migrations.md).

## Context

Project Studio must let independent projects, uploaded as HG-PDS data kits, run on the existing engine. Several parts of
the existing system assume a single case:

- The engine reads one built-in configuration from `data/synthetic/`.
- The engine addresses equipment by fixed slot codes (`TRB001`, `PMP002`, `RES001` …).
- Contracts and the registry fix `case_id = HG-001` and asset codes of the form `HG001-P{phase}-{SLOT}`.

Rewriting the engine for arbitrary topologies, or running one engine instance per project, was out of scope. Results for
a project must stay reproducible after its data changes.

## Decision

- **Compiled bundle per frozen version.** `compile_kit()` turns a validated kit, plus explicitly approved assumptions,
  into the same set of engine files as `data/synthetic/`, plus `registry.json` and a manifest of canonical hashes. The
  bundle is stored in `project_versions.bundle`. A database trigger makes the version immutable. `__bundle_sha256__`
  identifies it.
- **Request-scoped configuration, not a second engine.**
  - Intelligence keeps bundles in memory, registered with `PUT /pds/bundles`.
  - A request carrying `X-HydroGrid-Bundle: <sha>` sets a `ContextVar` that `read_config()` consults. An unknown hash
    returns 409 `bundle_unknown`.
  - A request without the header behaves exactly as before, so built-in HG-001 is unchanged.
  - Derived caches (annual forcing, UUID namespace) are keyed by the bundle.
- **Slot mapping instead of new engine identities.**
  - `resolve_slots()` assigns each project asset to an engine slot from its role tables.
  - The registry keeps `asset_code = HG001-P{phase}-{SLOT}` as an engine-internal code. The project's own ID is stored in
    `design_parameters.source_asset_id` and in `registry.json` `source_ids`, and the API and UI display it.
  - Registry rows are keyed by `(case_id, asset_code)`, with `case_id = <CODE>/v<n>`, so codes repeat safely across
    versions.
  - Asset UUIDs come from a namespace that includes the project code and the version label.
- **Supported topology is explicit.** `TOPOLOGY_LIMITS` (T1) lists the only tested configuration. Kits outside it are
  rejected at L6 and never adapted silently.
- **No silent defaults.** Any engine parameter that the kit does not supply is a required assumption. HG-001 values may
  be shown only as labelled suggestions, and are applied only after a recorded approval.

## Consequences

- One engine and one code path serve every project. HG-001 keeps its identities and behaviour, but its run IDs changed
  once, because the code hash includes `forcing.py`.
- A kit export of HG-001, re-imported as HG-002, reproduces HG-001 (24 h SCN-001 hybrid, maximum relative step
  difference 1.98e-9). This was a manual check; no automated test exists yet.
- The `HG001-` prefix in engine codes is visible in APIs, logs and the slot column for every project. It is an internal
  code, not the project's identity.
- Topologies other than T1 (for example 3 turbines or unequal units) need engine extensions plus new slot rules. They
  are not supported.
- Some method settings (dispatch rules, telemetry, climate multipliers, solvers) are copied from HG-001 into every
  bundle.
- Hourly weather is regenerated from the kit's monthly climatology, so a project's measured hourly series is not
  reproduced.
- Bundles registered with intelligence are lost on restart. Every job re-registers its bundle before it runs.
