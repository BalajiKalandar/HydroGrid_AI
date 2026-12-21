# ADR 0006: M2 engine, rule-based dispatch policy and labelled fallback solvers

Date: 2026-12-21. Status: implementation decision within approved M2 scope.

## Context
Spec 04 requires one deterministic engine in services/intelligence, four constrained modes,
independent water/electricity balances and no false solver claims. pandapower and WNTR are not
installed, and the 24 h lookahead/candidate optimisation is not yet built. A first policy that let
pumps use only solar surplus after local load never pumped: midday FPV (~7 MW AC) is always below
midday local load (~8.5 MW), consistent with the approved 57.8 GWh demand vs 32 GWh generation.

## Decision
- Engine in app/simulation; phase physics in app/phases (P1 reservoir, P2 generation and
  allocation, P3 network balance, P4 supply and pumps). Hourly, start-of-step head, explicit
  one-step transit ledger, per-step validation that raises on failure. No new service.
- Pump energy policy `floating_solar_allocation` (config/dispatch.json): pump power is capped
  at current FPV AC output and at import headroom, so pumping never needs hydro release or
  import beyond the 15 MW PCC limit and never causes unserved load. The bus is fungible, so
  local load may be imported while solar is allocated to pumping; this is reported, not hidden.
- Modes: water_priority imports first and releases hydro only beyond the import limit;
  grid_priority maximises hydro export; hybrid uses storage position against the seasonal
  target; manual pumps the requested fraction within the same caps. Safety thresholds
  (upper 10/20/90/95 MCM, lower 1/2/9 MCM) override every mode.
- Electrical and water networks use `simplified_active_power_balance_fallback` and
  `simplified_mass_balance_fallback`, labelled in every result. No AC or EPANET claims.
- Registry accepted as a representative MVP inventory once solver mapping passed.

## Consequences
Modes now differ materially (export versus recirculation), with ~64% nominal round trip shown
explicitly. Lookahead optimisation, AC load flow, pressure-dependent hydraulics, service tanks
and wastewater delay remain pending; replacing a fallback must keep the result contract and
validation. The dispatch policy is provisional and may be revised without architecture change.
