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

## G2 re-pilot (same point, damped stage 2, through API → worker)

Case `r-303ba99d1416`: Q 13 m³/s, opening 0.56, L0, 1500 iterations, 4 ranks, wall time 315 s, running as the non-root worker user.

| Quantity | Value |
|---|---|
| Runner head (mean, final 200) | 56.02 m (iterative half-range 0.06 %) |
| Torque | 165.8 kN·m (iterative half-range 0.03 %) |
| Shaft power | 6.51 MW |
| Runner hydraulic efficiency | **0.913** |
| Head stability / torque stability | 0.11 % / 0.07 % (gate 0.5 %): pass |
| Mass imbalance / Euler gap | 0.019 % / 1.4 %: pass |
| Final initial residuals | U ≈ 4e-4, p 2.7e-2, k 1.2e-4, ω 7e-5 (pilot: U ≈ 4e-3, p 0.11) |
| Cavitation screening margin | +40.0 kPa |

**Outcome: accepted.**

Finding: the efficiency moved from 0.904 (rejected pilot) to 0.913, which is 0.9 pp. The residuals fell by about an order of magnitude, so the first run was not iteratively converged, and its 0.9 pp difference was iterative error. That alone is the same size as the surrogate's 1 pp target. Two further checks follow: the same point at 3000 iterations (iterative convergence) and the L1/L2 mesh study (discretisation).

## Iterative convergence (same point, 3000 iterations)

Case `r-7d4c04cc491a` (wall time 533 s):

| | 1500 it | 3000 it | Difference |
|---|---|---|---|
| Runner head (m) | 56.019 | 56.032 | +0.02 % |
| Torque (kN·m) | 165.85 | 165.88 | +0.02 % |
| Runner efficiency | 0.913266 | 0.913267 | +0.0001 pp |

With the stage-2 numerics, 1500 iterations is iteratively converged for the design point; the iterative error is negligible against the 1 pp target. The DOE uses 1500 iterations, and each DOE case is still gated individually.

## Mesh study (same point, L0 → L1; L2 pending)

| | L0 `r-303ba99d1416` | L1 `r-0d06e0fc8b58` | Change |
|---|---|---|---|
| Cells (single passage) | 21,120 | 56,672 (refinement ratio ≈ 1.39 per direction) | |
| Iterations / wall time | 1500 / 315 s | 2000 / 1,213 s | |
| Runner head (m) | 56.02 | 56.19 | +0.30 % |
| Torque (kN·m) | 165.85 | 167.99 | +1.29 % |
| Runner efficiency | 0.9133 | 0.9223 | **+0.90 pp** |
| Euler gap / mass imbalance | 1.4 % / 0.019 % | 0.9 % / 0.010 % | both pass |
| Cavitation screening margin | +40.0 kPa | +34.1 kPa | −5.9 kPa |

Finding: the discretisation error on L0 is about as large as the surrogate's 1 pp efficiency target. Two consequences follow, and they are stated wherever L0 values appear:

- **Absolute L0 efficiencies are biased low by about 1 pp** relative to L1, and the bias may continue on L2. The surrogate is trained on L0 cases, so it learns the L0 solution. Its test metrics measure how well it reproduces L0 CFD, not the mesh-independent answer.
- **Relative comparisons on one mesh level** (the hill-chart shape, the location of the best-efficiency point, and optimiser deltas against the baseline evaluated with the same surrogate) are much less affected than absolute values. Their mesh sensitivity is not yet quantified.

L2 (2,500 iterations) is queued after the DOE. With three levels, the GCI and observed order are added here. If the order is not in the asymptotic range, the result is reported as such rather than extrapolated.

## Mesh study: three levels, observed order and GCI (2026-12-24)

L2 `r-4b0baf60dc37` (157,170 cells, 2,500 iterations) is accepted. The three levels use the same design point
(Q = 13 m³/s, 375 rpm). L0 is the iteratively converged 3,000-iteration run `r-7d4c04cc491a`. The refinement ratios
are r21 = 1.405 (L2/L1) and r32 = 1.390 (L1/L0), from the cube root of the cell ratio. The method is Celik et al.
(2008), with a safety factor of 1.25.

| Quantity | L0 | L1 | L2 | e32/e21 | Observed order p | Richardson estimate | GCI (L2) |
|---|---|---|---|---|---|---|---|
| Runner efficiency | 0.9133 | 0.9223 | 0.9283 | 1.49 | 1.29 | 0.939 | 1.47 % |
| Runner head (m) | 56.03 | 56.19 | 56.28 | 1.70 | 1.69 | 56.40 | 0.26 % |
| Torque (kN·m) | 165.88 | 167.99 | 169.37 | 1.53 | 1.37 | 171.70 | 1.72 % |
| Cavitation margin (kPa) | 40.3 | 34.1 | 29.7 | 1.42 | 1.15 | 20.6 | 38 % |

Findings:

- **Monotonic convergence.** For all four quantities 0 < e21/e32 < 1. However, the observed order (1.15–1.69) is below
  the scheme's nominal second order, so the solutions are **not yet in the asymptotic range**. The Richardson
  estimates are indicative only, not mesh-independent values.
- **Efficiency.** L0 sits about 2.6 pp below the Richardson estimate and about 1.5 pp below L2. Absolute L0
  efficiencies (which the DOE and the surrogate use) therefore carry a low bias larger than the 1 pp surrogate target.
  This confirms the earlier statement: compare relative values on one mesh level, not absolute values across levels.
- **Cavitation margin.** The margin keeps falling with refinement (40 → 34 → 30 kPa) and its GCI is 38 %. The L0
  screening margin is **optimistic** and must not be used as a cavitation clearance. A finer level is needed before
  any statement on cavitation.

## Model training on the full DOE (2026-12-24)

The DOE produced 32 cases: 20 accepted and 12 rejected (the rejections are low-flow, part-load stability failures).
The region split (sha256 `e856…5929`) gives 9 train, 7 validation and 4 test cases.

**Scalar surrogate `gpr-b32068a6d974`: NOT deployable.** It is a GPR (Matern 5/2 ARD plus white noise). The targets
were declared before any test result was seen.

| Test split (4 cases) | Result | Target | |
|---|---|---|---|
| Efficiency MAE / max | 2.10 pp / 3.35 pp | ≤ 1 pp | missed |
| Power mean relative error | 2.9 % | ≤ 2 % | missed |
| Torque mean relative error | 2.9 % | ≤ 3 % | met |
| 90 % interval coverage | 4 / 4 | | |
| Baseline (piecewise-linear) efficiency MAE | 13.3 pp | must beat | beaten |

On validation the efficiency MAE is 1.03 pp. The test error is a consistent +2.1 pp bias at mid openings (the worst
case is Q 9.8 m³/s, opening 0.60). With only 9 training points the part-load region is under-sampled. The surrogate
is therefore not used by the optimiser or the engine provider. The next step is more DOE cases in the 0.45–0.65
opening band; the test split is not to be re-drawn.

**Field model `pod-be908d7c7e83`: deployable.** It is POD (4 modes, 99.97 % energy) plus GPR on the blade-to-blade
static-pressure planes, trained on 16 cases (train and validation) and tested on the same 4 test cases.

| Metric | Result | Target |
|---|---|---|
| Test NRMSE (mean / max) | 0.79 % / 1.09 % | ≤ 5 % |
| Train-mean-field baseline NRMSE | 29 % | must beat |
| Projection floor (best possible with 4 modes) | 0.64 % | |

The field model reproduces **L0** pressure fields. The mesh bias above applies to it unchanged. Its outputs are
labelled `ai_field_estimate`.

**Not done in this session:** optimiser and allocation studies, because they need a deployable scalar surrogate.
The CFD verification of a candidate, the reference pack and the C0–C10 report are also still to do.
