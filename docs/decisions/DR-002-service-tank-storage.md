# DR-002 — Service-tank storage credit (provisional)

Status: **IMPLEMENTED with provisional values, at the project owner's request on 2026-12-22.** The values below are
screening assumptions, not designed, surveyed or approved. Change them in `data/synthetic/config/water_network.json`
(`service_storage`) and the manifest hash.
Related: [DR-001](DR-001-distribution-pumping-energy.md) (open item "service tanks get no storage credit"),
[ADR 0010](../adr/0010-dynamic-lift-pumping-energy.md), [KNOWN_ISSUES.md](../KNOWN_ISSUES.md).

Every number is synthetic, from the fictional HG-001 case. None is a real-world accuracy claim.

## 1. Problem

After DR-001 (E1), pumped water deliveries are limited to the pumping power served in the same hour. The service
tanks were not modelled, so any loss of pumping power (grid outage, load shedding) stopped municipal and industrial
supply at once. Real service tanks bridge such gaps for a few hours.

## 2. Model

- **One aggregate tank per service.** Municipal = SRV001–SRV004 (4 × 1 000 m³ = 4 000 m³); industrial = SRV005
  (2 000 m³). Capacities are the registry `design_parameters.capacity_m3`. Agricultural supply has no tanks.
- **Position in the ledger.** Tanks hold treated water downstream of the lower-reservoir withdrawal. They are outside
  the reservoir system balance; the supply ledger carries their change:
  `withdrawal = delivered + distribution loss + leakage + treatment reject + refill − release`.
- **Operating rule (provisional):**
  1. Pumping power serves the hour's demand first, in the DR-001 E1 priority order (municipal, industrial,
     agricultural).
  2. If the served power cannot lift the full demand, the tank releases the missing treated volume by gravity
     (no pumping power) down to the emergency reserve.
  3. Leftover water-distribution pumping power refills the tank towards its target level, limited by treatment
     capacity headroom and raw water above the lower reservoir's minimum storage. The refill is requested as part of
     the pumping load, so it is served last and can be shed.

## 3. Provisional values

| Parameter | Municipal | Industrial | Basis |
|---|---|---|---|
| Capacity | 4 000 m³ | 2 000 m³ | registry |
| Initial level | 80 % | 80 % | assumption |
| Target (refill) level | 80 % | 80 % | assumption: headroom for inflow variation |
| Emergency reserve (never released) | 20 % | 20 % | assumption: fire and emergency storage |

The releasable volume is therefore 2 400 m³ municipal and 1 200 m³ industrial from the target level.

## 4. Checks

- The supply ledger residual includes the tank change (tolerance unchanged).
- Each step checks tank levels within [0, capacity] and that no release goes below the reserve.
- The E1 pumping-power residual still holds: releases use no power; refills use exactly the leftover served power.
- Forecasts start from the tank levels at the cutoff hour (optional fields; runs persisted before DR-002 start at
  the initial level).

## 5. Not modelled

Per-tank levels and their hydraulic connections, tank inflow/outflow rate limits, water age and quality, the WNTR
verification's tank dynamics (WNTR keeps fixed-head tanks), and any tank-level-based pump control.

## 6. Effect

The engine version is `HG001-engine-m2-1.2.0-dr002`, so every run ID changes. Measured effects on the scenarios are
recorded in [BACKEND_PROGRESS.md](../BACKEND_PROGRESS.md), "DR-002".
