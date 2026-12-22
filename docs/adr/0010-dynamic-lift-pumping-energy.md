# ADR 0010: Pumping energy from the dynamic lift; pumped delivery limited by served power

Date: 2026-12-22. Status: accepted. The project owner approved
[DR-001](../decisions/DR-001-distribution-pumping-energy.md) as "Option B + E1". This ADR supersedes the
M2 engine's flat 30 m distribution-pumping surrogate (`case.json` `provisional.distribution_head_m`). The
dispatch policy in [ADR 0006](0006-m2-engine-dispatch-policy-and-fallback-solvers.md) stands.

## Context

The M2 engine charged all distribution pumping at a flat 30 m head and 75% efficiency, and placed it inside
the `water_infrastructure` load (500 kW average / 1.2 MW peak). B3b's independent WNTR solve on the
accepted registry terrain showed lifts of 51–178 m: about 5× the pumping energy, mostly for irrigation. The
surrogate also let water reach customers during a grid outage while the pumps had no power.

## Decision

- **Calculation.** `services/intelligence/app/phases/water/pumping.py` computes pumping in the engine.
  - It is closed-form and deterministic, and uses no WNTR at run time.
  - For each radial transmission main in `config/water_network.json`:
    `lift = max(0, z_dest + required_residual + h_f(Q) − H_source)`.
  - `h_f` is Hazen-Williams friction, in the EPANET/WNTR form.
  - `H_source` is the lower-reservoir stage at the start of the step, or a fixed clearwell level.
  - `P = ρ g Q lift / η`, with η = 0.75 (provisional).
- **Load categories.**
  - `water_distribution_pumping` (BUS001) covers raw water to treatment and treated water to the service
    tanks, for the municipal and industrial chains.
  - `irrigation_pumping` (BUS001) covers raw water to the agricultural zones.
  - `water_infrastructure` keeps only treatment and auxiliaries: 263 kW average / 631 kW peak. That is
    the non-pumping share of the former category, so nothing is double-counted.
  - Return pumping stays separate.
- **Shed order** (`config/dispatch.json`): return_pump, agricultural, irrigation_pumping, commercial,
  industrial, residential, water_distribution_pumping, water_infrastructure, station_auxiliary.
  - A settings validator requires every load category to appear exactly once.
- **E1 coupling, within one step:**
  1. Water availability sets the requested deliveries.
  2. Their pumping power is added to the loads.
  3. The electricity balance serves or sheds it.
  4. `limit_to_power` reduces deliveries to what the served pumping power can lift: municipal before
     industrial on the distribution load, agriculture on the irrigation load.
  5. Only then are the lower-reservoir withdrawal and spill computed.
  - The environmental release needs no pumping and is unaffected.
  - Service-tank storage is not credited, because tank levels are not simulated.
  - A main with zero lift would be gravity-fed (no power); none is at this case's water levels.
  - Shortfalls and unserved load are recorded explicitly.
- **Validation:** pumped deliveries must use exactly the served pumping power
  (`residual_pumping_power_w` ≤ 0.01 W).
- **WNTR stays an opt-in, independent verification.** Its `pumping_power_not_served` violation remains as
  a guard; after E1 it should never occur.
- `provisional.distribution_head_m` (30 m) stays in `case.json`, because the approved case contract
  requires it. The engine no longer reads it. Removing it is left for a later contract migration.
- **No capacity was changed.** That covers generation, transformers, pumps, PCC import/export limits,
  terrain and the registry.

## Consequences

- The normal-scenario water-pumping load rises from about 0.24 MW to about 1.18 MW. Grid exchange
  shifts by about 36–49 MWh over 48 h, depending on the mode.
- During a grid outage, pumped water deliveries stop. SCN-010 now records a 7,437 m³ shortfall that the
  old engine hid.
- All run IDs change: engine version `HG001-engine-m2-1.1.0-dr001`, new config hashes. Demo and
  acceptance numbers were re-measured.
- API contract changes are additive.
  - New optional step fields; see [BACKEND_API.md](../BACKEND_API.md).
  - Two new load keys appear in `load_demand_w`, `load_served_w` and `load_unserved_w`.
  - The hydraulic output adds `engine_pumping_*` and `delta_vs_engine`. The pre-DR-001
    `simplified_*` / `delta_vs_simplified` names are still emitted as deprecated aliases with the same
    values, because the frontend F5 view reads them.
- **Limitations remain:**
  - Radial mains with provisional sizes and residual pressures.
  - A single provisional efficiency.
  - No pump curves, no tank dynamics.
  - Treatment load is profiled, not driven by flow.
