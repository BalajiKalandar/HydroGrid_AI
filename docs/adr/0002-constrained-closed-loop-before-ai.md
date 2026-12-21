# ADR 0002: Deterministic closed-loop constraints precede AI

Date: 2026-12-21. Status: accepted; records existing P0 decisions.

## Decision

Implement water_priority, grid_priority, hybrid and manual with common physical
limits before LLM orchestration. Phase 1 owns storage and receives pumped return
water at the next timestep. Phase 2 owns generation and allocation. Phase 3
supplies demand and export limits. Phase 4 owns downstream supply and pumping.
Central intelligence coordinates bounded scenarios within the existing service.

Manual requests cannot bypass minimum reserves, flood headroom, available water,
pump power/flow limits, export limits or equipment availability. Grid demand is a
target; report shortages, spill and curtailment. Pump into controlled storage,
never unrestricted catchment terrain. Pumping consumes energy; the illustrative
85% turbine and 80% pump efficiencies imply 68% round-trip efficiency before
additional losses. No perpetual-energy or calibrated-accuracy claims.

## Consequences

Require independent upper/lower water balances, electricity balance, and tests
for shortages, spills, pump faults, full/empty storage and delayed feedback.
The existing illustrative script and baseline smoke tests do not meet this gate.
Constant head and zero auxiliary losses remain disclosed simplifications.
LLMs may later explain validated results; they do not override constraints.

Reference: [closed-loop requirements](../closed-loop.md).
