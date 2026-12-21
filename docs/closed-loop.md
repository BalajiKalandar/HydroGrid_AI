# Closed-loop water–energy dispatch (P0)
Jury enhancement: renewable-assisted pumped storage, not perpetual generation. Pump into controlled upper storage, not uncontrolled catchment terrain. Existing four phases and three application services remain.
## Modes
- water_priority: maximize feasible pumping then export remaining power.
- grid_priority: meet feasible grid demand first, then pump surplus.
- hybrid: deterministic storage/demand-aware allocation first; later optimize forecasts with SciPy/OR-Tools.
- manual: operator requests a pump fraction; physical constraints always override.
## Physics
Hydro MW = rho*g*Q*H*eta_t/1e6. Pump flow = MW*1e6*eta_p/(rho*g*H). At 85% turbine and 80% pump efficiency, idealized round-trip efficiency is 68%; external solar energy is needed to compensate losses. No net energy creation.
At each hourly step, account for inflow, turbine discharge, spill, essential downstream release, pump transfer and losses in both reservoirs. Pump transfer cannot exceed available lower water above reserve or upper headroom; limit pump power, flow, grid export and equipment availability. Grid demand is a target, not a guaranteed supply. Track curtailment and shortfalls. Use prior timestep state; no instantaneous recursive events. Preserve flood headroom and minimum storage. Baseline constant head and zero auxiliary losses are simplifying assumptions, not real plant specifications.
## Demo
Compare identical initial conditions across modes: solar surplus, evening peak, drought, heavy rainfall. Show allocation MW/MWh, returned volume, upper/lower storage, grid shortfall, spill and reasons. CesiumJS maps water routes; Three.js equipment views optional. LangGraph coordinates validated tools; LLM explains results only. No real actuation.
## Ownership
Phase 1 storage/forecast; Phase 2 generation/dispatch; Phase 3 demand/export constraints; Phase 4 downstream supply/pumping; central AI scenario orchestration. Persist scenario ID, timestamp, units, provenance and decisions. Implement API/dashboard integration locally with Codex.

## Approved integrated model
[Simulation specification](specifications/04-simulation-engine.md) and [case study](specifications/01-case-study.md) supersede constant-head screening assumptions for new runs. Keep next-step return transit, dynamic head, losses, explicit shortages and independent balances. Legacy baseline remains a fixture until migration.
