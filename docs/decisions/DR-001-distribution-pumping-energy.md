# DR-001 — Distribution pumping energy is about 5× under-counted

Status: **DECIDED — Option B + E1, approved by the project owner on 2026-12-22** (decision recorded in
section 8). Implementation is tracked separately in section 9.
Raised: 2026-12-22, from the B3b hydraulic verification (branch `feature/backend-hydraulics`).
Related: [BACKEND_PROGRESS.md](../BACKEND_PROGRESS.md) (section B3b), [KNOWN_ISSUES.md](../KNOWN_ISSUES.md),
[spec 04 — simulation engine](../specifications/04-simulation-engine.md), [AGENTS.md](../../AGENTS.md).

This document is self-contained: it explains the problem, the evidence, the options and what must be
decided. Every number is synthetic, from a fictional case (HG-001). None is a real-world accuracy claim.

---

## 1. Background (what the system is)

HydroGrid HG-001 is a synthetic digital twin of a pumped-storage hydro and water system. It has an upper
reservoir, turbines, a lower reservoir, return pumps, floating solar, a local 11/33 kV grid, water
treatment and municipal, industrial and agricultural water supply. An hourly simulation engine
(`services/intelligence/app/simulation/engine.py`) keeps two independent balances every hour, each
validated to tight tolerances:

- a **water ledger**: how much is withdrawn from the lower reservoir, treated, delivered, lost or leaked;
- an **electricity balance**: generation + import = loads + export + losses. One of the loads is
  `water_infrastructure`: water treatment and the pumps that move water to customers.

The project rules ([AGENTS.md](../../AGENTS.md)) say: validate water and energy conservation, do not
invent model accuracy, document provisional parameters, and **escalate capacity changes** rather than
make them silently. This document is that escalation.

## 2. The problem in one paragraph

The engine prices all distribution pumping with a single provisional assumption: every cubic metre
delivered is lifted **30 m** at 75% efficiency (`case.json` → `provisional.distribution_head_m = 30`,
`distribution_efficiency = 0.75`). The new hydraulic check solves the actual pipe network on the
registry's synthetic terrain. It finds that the water has to be lifted **51–178 m**, not 30 m. As a
result, real pumping takes about **5× the energy** the electricity balance charges for it.

## 3. Evidence (SCN-001 "Normal operation", hybrid mode, 48 h)

| Pumping stage | Mean power (hydraulic check) | Flow | Lift needed |
|---|---|---|---|
| Raw water: lower reservoir → treatment plants (WTP001, ITP001) | 118 kW | 0.164 m³/s | 53–57 m |
| Treated water: plants → 5 service tanks (SRV001–005) | 153 kW | 0.156 m³/s | 56–82 m |
| Irrigation: lower reservoir → 5 farm zones (AZN001–005) | **907 kW** | 0.448 m³/s | **136–178 m** |
| **Total** | **1,178 kW** | | |
| Engine today (30 m surrogate) | **237 kW** | | 30 m |

- Ratio: **4.97×** (56.5 MWh vs 11.4 MWh over 48 h). In SCN-003 "Drought", where irrigation is cut,
  the ratio is 4.61× (283 kW vs 61 kW).
- The whole `water_infrastructure` load category (`config/demand.json`) averages **500 kW**, with a
  1.2 MW peak, and the pumping is supposed to be part of it. The pumping alone needs ~1.18 MW, so it does
  not fit inside the category at all.
- Irrigation is **77%** of the gap. The farm zones sit at 646–685 m ground elevation. The lower
  reservoir surface is 531–545 m and the upper reservoir surface at most 600 m, so the farms are above
  **both** reservoirs and cannot be supplied by gravity from either.
- Reservoir stages: lower 530.9 (minimum) – 544.6 m (full); upper 565.8 (minimum) – 600.0 m (full).
  Treatment plants 581.5 / 583.9 m; municipal zones 599.5–625.3 m; industry 624.7 m.

**Why it matters:** the electricity balance, net export, import and the dispatch decisions that depend
on them (grid_priority, hybrid) are all computed with ~0.94 MW too little load whenever irrigation runs.
The KPIs shown in the UI are therefore optimistic. Spec 04 already requires "pumping energy from
flow/head/efficiency; distinguish irrigation, distribution, return pump and aux", and the 30 m surrogate
does not meet that.

**Related inconsistency (decide together):** during a grid outage (SCN-010) the electricity balance sheds
the `water_infrastructure` load, but the water ledger still delivers pumped water. The hydraulic check
now reports this as `pumping_power_not_served` in each outage hour.

## 4. How the hydraulic check got these numbers (for verification)

- Code: `services/intelligence/app/phases/water/hydraulics.py`; parameters:
  `data/synthetic/config/water_network.json` (all marked provisional).
- Elevations come from the accepted asset registry (a test keeps them in sync). Pipe lengths are
  straight lines between registry coordinates. Diameters, roughness, tank levels and required residual
  pressures are provisional screening assumptions.
- Lift = the pressure shortfall at each destination when water flows by gravity from its source, using
  Hazen–Williams friction. Tests re-derive it by hand. Power = ρ·g·Q·lift / 0.75 (the engine's own
  efficiency, so the comparison is like for like).
- Lift is dominated by elevation, not by the invented pipe sizes: friction is only a few metres per
  branch. Changing diameters would not close the gap.

## 5. Options

### Option A — Keep the 30 m surrogate and document it

- Change: none (docs only).
- Effect: results stay as they are, and stay ~0.94 MW optimistic.
- Pros: no effort; no change to demo numbers or run IDs.
- Cons: knowingly keeps an energy balance that contradicts the twin's own terrain and spec 04. Weak for a
  jury/demo if someone asks how pumping energy is computed.

### Option B — Compute pumping energy from the real lift (recommended direction)

- Change: the engine computes each pumping stage's power from flow × lift / efficiency. The lift comes
  from destination elevation + friction + required pressure − source level, which is what the hydraulic
  check already computes for these radial mains. It can be a closed-form calculation inside the engine,
  so WNTR stays an optional verification and not a hard dependency.
- Also needed: split the load into `water_distribution_pumping` and `irrigation_pumping` (spec 04 asks for
  this), keep `water_infrastructure` for treatment and auxiliaries, and raise the demand configuration so
  the categories are consistent. The engine refuses to start if nominal pumping exceeds the
  `water_infrastructure` category.
- Effect: about +0.94 MW average load when irrigation runs, less net export or more import, and
  different dispatch choices. Every run result and run ID changes; DEMO.md and ACCEPTANCE.md numbers
  must be re-measured.
- Pros: physically consistent; meets spec 04; still deterministic and conservation-checked.
- Cons: a capacity/assumption change (needs your approval); demo numbers change; 1–2 days of work
  including tests and re-acceptance.

### Option C — Change the synthetic design so less lift is needed

- Examples: move the farm zones and treatment plants lower in the synthetic terrain, or lower the terrain
  around them; or treat irrigation as off-grid/farmer-pumped and outside the twin's electricity balance
  (must then be stated explicitly, never hidden).
- Effect: the registry, geography, GIS map and asset coordinates change (`HG001-assets` is an
  accepted registry, so this needs a new registry version and re-acceptance).
- Pros: could keep loads near today's values.
- Cons: changes accepted assets and the map; it is design re-work, not a model fix; moving irrigation off
  the balance narrows the twin's scope.

### Option D — Combine: decide irrigation's design (C) first, then compute energy from lift (B)

- Irrigation is 77% of the gap and is a design question (should 2,000 ha of farmland sit 100–150 m above
  the source?). Once that is settled, Option B makes whatever remains physically correct.

### Related decision for SCN-010 (grid outage)

- E1: during an outage, stop pumped deliveries (only tank storage and gravity supply continue) and record
  shortfalls. Physically consistent, but changes outage results.
- E2: keep deliveries and leave the `pumping_power_not_served` violation as an explicit report.

## 6. Recommendation (from the engineering side — the decision is yours)

**Option B now**, with irrigation pumping as its own load category, plus **E1** for outages. Optionally
revisit irrigation siting (C) later as a separate design change. Reasons: it is the only option that
makes the electricity balance consistent with the twin's own terrain and spec 04, it needs no change to
the accepted registry, and it keeps a single source of truth (the engine) with the WNTR check as an
independent verification. The cost is that demo and acceptance numbers change and must be re-measured.

## 7. What needs to be decided

1. Which option: **A**, **B**, **C** or **D**?
2. If B or D: is ~+0.94 MW average water-pumping load acceptable as the new baseline, and should
   irrigation be a separate load category? Should the 75% pumping efficiency stay?
3. If C or D: may the accepted asset registry and terrain be revised (new registry version)?
4. Outage behaviour: **E1** (stop pumped deliveries) or **E2** (keep and report)?
5. Is it acceptable that all run IDs and demo/acceptance numbers change, with re-measurement?

Reply with the choices (for example "B + E1, keep 75%, irrigation separate"). Implementation will
follow on a new branch, with tests, conservation checks and updated docs, and this file will move to
status DECIDED with the decision recorded.

---

## 8. Decision (recorded 2026-12-22)

The project owner approved **Option B + E1** with these terms:

| Item | Decision |
|---|---|
| Pumping energy | Calculated from flow, the dynamic source level, destination elevation, friction losses, required residual pressure and efficiency, instead of a fixed 30 m |
| New baseline | About +0.94 MW for the tested normal scenario is accepted |
| Irrigation pumping | A separate electrical load category |
| Pumping efficiency | 75% kept, still provisional |
| Geography, terrain, asset registry | Not changed |
| Grid outage (E1) | Pumping-dependent supply stops when power is unavailable |
| Run IDs and results | May be regenerated; demo and acceptance numbers must be re-measured and validated |
| WNTR | Kept as the independent hydraulic verification |

Conditions set with the approval:

- The engine uses a lightweight deterministic calculation; WNTR only verifies it.
- Water delivery and electrical power stay consistent within each timestep.
- Pumping, treatment and auxiliary loads are never double-counted. Return pumping stays separate.
- When power is lacking, pumped deliveries are reduced or stopped by the safety and essential-service
  priorities. Gravity or tank supply counts only where it physically exists and is explicitly accounted
  for. Unlimited tank storage is never assumed.
- Unmet water and unserved electricity are recorded explicitly.
- All four dispatch modes and the safety constraints are kept.
- Generation, transformer, pump and grid import/export capacities are not raised to absorb the new
  demand. Any further capacity change is escalated for approval.

## 9. Implementation status (tracked separately from the decision)

**Implemented and validated on branch `fix/dr-001-pumping-energy`. Not merged:** integration
verification and the owner's approval are still pending. Details are in
[BACKEND_PROGRESS.md](../BACKEND_PROGRESS.md) (section DR-001) and
[ADR 0010](../adr/0010-dynamic-lift-pumping-energy.md).

What was built:

- **Closed-form pumping calculation.** `app/phases/water/pumping.py` computes each transmission main's
  lift as `max(0, z_dest + residual + h_f(Q) − H_source)`.
  - `h_f(Q)` is the Hazen-Williams friction loss, in the same form as EPANET/WNTR.
  - `H_source` is the lower-reservoir stage at the start of the step, or the fixed clearwell level.
  - Power = ρgQ·lift / 0.75.
- **Two new loads**, `water_distribution_pumping` and `irrigation_pumping`. `water_infrastructure` is now
  treatment and auxiliaries only: 263 kW average / 631 kW peak, the non-pumping part of the former
  500 kW / 1.2 MW.
- **Shed order:** return_pump, agricultural, **irrigation_pumping**, commercial, industrial, residential,
  **water_distribution_pumping**, water_infrastructure, station_auxiliary.
- **E1 coupling.**
  - Pumping demand comes from the flows that water availability allows.
  - The electricity balance serves or sheds it.
  - The delivered water is then reduced to what the served pumping power can lift, municipal before
    industrial, with irrigation on its own load.
  - Service tanks earn no storage credit, because tank levels are not simulated. A main whose lift is
    zero would be gravity-fed; none is at the case's water levels.
- **New validation check.** Pumped deliveries must use exactly the served pumping power: residual
  ≤ 0.01 W.

Before vs after, 48 h, all modes. Previous = engine at `c10c5af` with the 30 m surrogate.

| Scenario (mode) | Pumping (mean) | Net export | Water shortfall |
|---|---|---|---|
| SCN-001 normal (hybrid) | 237 → 1,178 kW | −259.4 → −302.0 MWh | 0 → 0 |
| SCN-001 normal (grid priority) | 237 → 1,153 kW | +231.3 → +195.4 MWh | 0 → 0 |
| SCN-003 drought (all modes) | 61 → 283 kW | −223.9 → −234.7 MWh | unchanged (65,753 m³ irrigation) |
| SCN-004 high solar (water priority) | 237 → 1,182 kW | −325.2 → −371.5 MWh | 0 → 0 |
| SCN-004 high solar (grid priority) | 237 → 1,153 kW | +252.8 → +217.0 MWh | 0 → 0 |
| SCN-010 grid outage (hybrid) | 237 → 1,080 kW | −229.7 → −268.4 MWh | **0 → 7,437 m³** (municipal 1,125; industrial 833; agricultural 5,479) |

- **SCN-010.** Before the fix, the outage hours delivered pumped water with no power. Unserved
  electricity was 29.2 MWh then and is 33.0 MWh now; the rise is the pumping load that could not be
  served.
- **SCN-008.** The transformer limit still sheds 0.84 MWh, all of it commercial and agricultural load,
  which come ahead of pumping in the shed order.
- **Capacities and water.** No capacity was changed. No scenario has new water shortfalls except during
  the outage.
