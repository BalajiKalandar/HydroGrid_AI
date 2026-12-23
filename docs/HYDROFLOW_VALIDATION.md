# HydroFlow validation record

This file records what has been checked, with the numbers as produced. It includes failures and limitations. Nothing here is measured plant data. The runner is the synthetic HG-SYN-F1 (see the specification).

Environment: OpenFOAM v2506 (pinned image digest), 4 MPI ranks, Docker VM (14 CPUs shared, no GPU). Date: 2026-12-23.

## G0 — solver set-up benchmarks (canonical pipe flow)

These use an axisymmetric wedge pipe, D = 0.1 m, L = 6 m. The friction factor is fitted from dp/dx over 60–90 % of the length (fully developed region).

| Case | Cells | f (CFD) | Reference | Error |
|---|---|---|---|---|
| Laminar Re 500 | 5,760 (240 × 24) | 0.12841 | 64/Re = 0.12800 (exact) | +0.32 % |
| Laminar Re 500, fine | 11,560 (340 × 34) | 0.12847 | 0.12800 | +0.37 % |
| RANS k-ω SST + wall functions, Re 10⁵ | 5,760 | 0.01688 | Colebrook–White smooth 0.01799 (empirical) | −6.1 % |

Findings:
- **Laminar results are within 0.4 % of the exact solution.** The error does not fall with refinement. The residual +0.3–0.4 % is therefore not discretisation error, and likely comes from the fit window or the cell-to-face mean-velocity definition on the wedge. It is recorded, not tuned away.
- **The RANS pipe under-predicts friction by 6.1 %.** That is larger than the few-percent band usually expected. It is consistent with wall functions on a mesh whose first-cell y+ was not tuned for this case. Torque, which dominates runner efficiency, is mostly pressure torque on the blades and is less sensitive to wall shear. Even so, the runner efficiency carries an unquantified wall-modelling uncertainty of this order on the friction part of the losses.

## G2 pilot — runner design point (Q 13 m³/s, opening 0.56, mesh L0)

The pilot ran 1500 iterations (300 first order, then 1200 linearUpwind) on 4 ranks, with a wall time of 753 s.

| Quantity | Value |
|---|---|
| Runner head (last iteration) | 56.00 m |
| Runner head, mean of the final windows | 55.82–55.95 m (by 200-iteration window) |
| Torque (×13 blades) | 164.0 kN·m |
| Shaft power | 6.44 MW |
| Runner hydraulic efficiency | 0.904 |
| Mass imbalance | 0.033 % (gate ≤ 0.1 %): pass |
| Euler torque gap | 1.7 % (gate ≤ 3 %): pass |
| Torque stability (final 200, peak-to-peak / mean) | 0.24 % (gate ≤ 0.5 %): pass |
| Head stability (final 200) | **0.53 % (gate ≤ 0.5 %): FAIL. Case rejected.** |
| Cavitation screening margin | +46.7 kPa above vapour pressure (screening only) |
| checkMesh | all checks pass except non-orthogonality (mean 48.1°, max 80.2°; 9,476 severely non-orthogonal faces) |

**Outcome: rejected by the predeclared head-stability gate. The gate was not changed.** Two follow-up changes were made, both recorded in the specification:
1. **Reported values became means over the final 200 iterations.** The head was a bounded oscillation with no drift (window means within 0.13 m), and the last-iteration value (56.00 m) sat above every window mean, so a single sample was biased. Half the peak-to-peak range is now reported as the iterative uncertainty.
2. **Stage-2 numerics were damped** (p relaxation 0.3 → 0.2, U/k/ω 0.6 → 0.5, p relTol 0.01 → 0.001) to reduce the oscillation. This change was decided before re-running the pilot.

## G2 re-pilot

Pending (running at the time of writing); results are appended below when available.
