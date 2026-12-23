# HydroFlow Intelligence — specification (Phase 2 CFD and AI)

Status: current_approved for the scope below (owner decisions 2026-12-23). Applies to the HG-001 Phase 2 hydro units.
Everything in HydroFlow describes a **synthetic** reference runner. It is not a manufacturer design and not measured plant data.

## 1. Purpose and boundaries

HydroFlow adds a computational-fluid-dynamics (CFD) and AI layer to the Phase 2 hydro units. It does four things.
1. **Solve the flow.** It solves the flow through one Francis runner blade passage with OpenFOAM. Torque, head, hydraulic efficiency, flow fields and a cavitation screen come from the solved field.
2. **Learn a surrogate.** It trains a Gaussian-process surrogate only on CFD cases that passed the convergence gates. The surrogate reports uncertainty and refuses to predict outside its training support.
3. **Search operating points.** It searches the surrogate for single-unit operating points and multi-unit flow allocations under constraints. Each recommendation is compared with the engine's constant-efficiency dispatch.
4. **Verify candidates.** It sends a candidate back to CFD for independent verification on request.

What HydroFlow does not do:
- **No actuation.** Recommendations are advisory. A person records accept-for-review or reject with a reason (`hydroflow_studies.decision`). No code path writes setpoints to equipment.
- **Engine unchanged by default.** The simulation engine keeps its constant turbine efficiency (0.90) and generator efficiency (0.96) unless a what-if run opts in to a validated provider (section 8).
- **Optional.** The worker runs under the compose profile `hydroflow`. The application starts and works without it, serving the reference pack (section 9).

## 2. Provenance vocabulary

Every number shown carries one of these labels (UI badge, API field `provenance`, Central AI statement kind):

| Label | Meaning |
|---|---|
| `cfd_solved` | OpenFOAM v2506 solution that passed every recorded gate (section 5). Rejected cases are shown as rejected and never used for training. |
| `reference_pack` | `cfd_solved` results precomputed by the worker and shipped in `data/hydroflow-reference`. The values are copied unedited. |
| `surrogate_predicted` | GPR prediction with a 1σ uncertainty, inside the trained envelope and support only. |
| `ai_field_estimate` | POD + GPR reconstruction of a pressure plane (section 6a). Never presented as CFD; refused out of distribution or when the model missed its target. |
| `analytical` | Closed-form relation, such as the sizing correlations and the engine's constant-efficiency baseline. |
| `illustrative` | Display aid only, such as the replication of the periodic passage into a full runner in the 3D view. |

## 3. Design decision register

| ID | Decision | Basis |
|---|---|---|
| HF-D1 | **Geometry: synthetic parametric runner HG-SYN-F1** sized from de Siervo & de Leva (1976) for the registry duty (2 × 6 MW, 48 m nominal net head). No third-party CAD is used. | Owner decision 2026-12-23 ("Synthetic parametric") |
| HF-D2 | **Speed: 375 rpm**, a 16-pole synchronous unit at 50 Hz, with fixed speed in every case and the surrogate. | Owner decision 2026-12-23 |
| HF-D3 | **Engine coupling: optional, versioned efficiency provider.** It is opt-in per what-if run and only enabled once the surrogate meets its predeclared targets. The default engine is unchanged. One demo re-seed on the dev stack is allowed. | Owner decision 2026-12-23 |
| HF-D4 | **Compute budget:** 4 threads, 6 GB, one CFD job at a time. | Owner decision 2026-12-23 |
| HF-D5 | **Solver: OpenFOAM v2506** (OpenCFD/ESI, GPL-3.0), run as an unmodified separate program in a pinned image (`opencfd/openfoam-run:2506@sha256:6904…0afc5`). HydroGrid code only writes input files and reads outputs. | Licensing: separate program, no linking |
| HF-D6 | **Physics:** steady RANS, k-ω SST with wall functions, frozen-rotor MRF on a single periodic passage (13 blades, rotational cyclic). | Industry-standard design-point method; transient rotor-stator effects are out of scope |
| HF-D7 | **Boundary conditions:** the inlet prescribes the unit discharge Q and an absolute flow angle α from the guide-vane opening, α = 8° + opening × 26° (**synthetic linear calibration**, not a measured wicket-gate characteristic). The outlet holds a fixed mean pressure. Head is a result. | Avoids an unvalidated distributor model |
| HF-D8 | **Gates (declared before the first case):** torque and head peak-to-peak over the final 200 iterations ≤ 0.5 % of the mean; mass imbalance ≤ 0.1 %; Euler torque within 3 % of the integrated torque; 0 < η < 1; generating torque > 0. Gates are never relaxed after seeing results. | Section 5 |
| HF-D9 | **Surrogate targets (declared before training):** test-split efficiency MAE ≤ 1 pp, mean power relative error ≤ 2 %, torque ≤ 3 %. A model that misses any target is labelled exploratory and cannot feed the engine provider. | Section 6 |
| HF-D11 | **Field AI (C8) is a POD + GPR baseline, not a neural operator.** No GPU and a small CFD dataset make a trained deep field model unjustifiable. Target, declared before training: mean test NRMSE ≤ 5 % of each plane's 2–98 % pressure range and better than the train-mean field. | Section 6a |
| HF-D10 | **Cavitation:** pressure-based screening only, using minimum first-cell blade pressure, synthetic tailwater at 525 m, 2 m submergence and 0.80 draft-tube recovery. This is not a cavitation simulation. | Section 5 |

## 4. Geometry and mesh (HG-SYN-F1)

- **Sizing (de Siervo & de Leva):** n_s = n√P/H^1.25, giving outlet (band) diameter D3, crown inlet diameter D2 and distributor height H2. The meridional crown and band are Bézier curves, and every value is recorded in the geometry manifest with a SHA-256.
- **Blades:** thin blades (zero thickness) with radial leading-edge stacking. Camber comes from velocity triangles at the design point (Q 13 m³/s, design η_h 0.94 used only for inlet swirl), with an equal-wrap constraint on all spans.
- **Not modelled:** spiral casing, stay vanes, guide vanes (replaced by the inlet flow angle), seals and leakage, disc friction, blade thickness. The efficiency is therefore a **runner hydraulic efficiency**. It is higher than a complete-machine efficiency and must not be compared with the engine's 0.90 without saying so.
- **Mesh:** a structured hexahedral H-grid written directly as an OpenFOAM polyMesh. There are three levels (factor 1.4 per direction); level 0 has 21,120 cells per passage. checkMesh passes every check except non-orthogonality (pilot: mean 48°, maximum 80°). The schemes use limited non-orthogonal correction (0.33) and three non-orthogonal correctors. A mesh study (levels 0–2, grid convergence index) quantifies the discretisation uncertainty; see HYDROFLOW_VALIDATION.

## 5. CFD case and acceptance

- **Two solver stages:** stage 1 runs 300 iterations of bounded first-order upwind. Stage 2 switches to bounded linearUpwind with stronger under-relaxation (p 0.2, U/k/ω 0.5, p relTol 0.001). The defaults are 1500 iterations on 4 MPI ranks.
- **Outputs:**
  - Torque comes from the forces function object on blade, crown and band, multiplied by the number of blades.
  - Head is (total pressure in − out)/g, flux-weighted, with elevation included.
  - η_h = Tω/(ρgQH).
  - Reported values are **means over the final 200 iterations**. Half the peak-to-peak range is the iterative uncertainty. This changed after the pilot: last-iteration sampling of a bounded oscillation was biased.
- **Independent checks:**
  - an Euler angular-momentum torque from the boundary fluxes;
  - inlet/outlet mass balance;
  - checkMesh quality;
  - residual histories.
- **Statuses:**
  - `accepted`: all gates pass. Only these train the surrogate.
  - `rejected`: solved but at least one gate failed. Shown, never trained on.
  - `failed`: the solver or post-processing errored. Quarantined.
  - `cancelled`.
- **Identity:** content-addressed case IDs `r-<sha256(inputs, mesh, iterations)[:12]>`. Every case stores `case_input_sha256` and `geometry_sha256`.

## 6. Surrogate

- **Data:** Sobol design (scrambled, seed 20261223) over Q 6–15 m³/s × opening 0.3–1.0, plus any accepted verification cases.
- **Split:** by **region groups**, using k-means over the normalised inputs, so whole clusters go to train / validation / test (about 60/20/20). This makes the test split a held-out region, never randomly interleaved rows. The split has a SHA-256.
- **Model:** one GPR per target (runner head, torque, cavitation margin), with a Matérn 5/2 ARD kernel plus white noise. Efficiency and power are derived from head and torque, and uncertainty is propagated to first order. The 90 % intervals are calibrated on the validation split.
- **Out-of-distribution rule:** outside the envelope, or nearest training point further than 1.5 × the training nearest-neighbour spacing. OOD points are flagged and excluded from optimisation.
- **Reported metrics:**
  - test metrics against HF-D9;
  - the worst test case;
  - interval coverage;
  - a piecewise-linear interpolation baseline on the same split;
  - inference latency.
  - With few CFD cases the test split is small, so the metrics are indicative and stated as such.

## 6a. Field AI baseline (C8)

- **Data:** static pressure on the 10/50/90 % span blade-to-blade planes of accepted DOE cases, mesh level 0 only (identical plane shape). Same region split as the surrogate; train and validation are pooled because POD has no tuned hyperparameter beyond the energy rule.
- **Model:** POD (SVD of the centred snapshots, modes up to 99.9 % energy, at most 8 and fewer than the training cases) with one GPR (Matérn 5/2 ARD plus white noise) per mode coefficient on (Q, opening).
- **Metrics:** mean and maximum test NRMSE, the train-mean-field baseline, and the projection floor (best possible with the retained modes). Held-out predictions are stored with the model so the UI shows CFD and AI side by side on the same colour range.
- **Use:** display and exploration only. It does not feed the optimiser or the engine. Predictions are refused when the model missed HF-D11 or the point is out of distribution (same rule as the surrogate).

## 7. Optimisation and allocation

- **Single unit:** searches along the line H_runner(Q, opening) = site head (surrogate). Objectives are max power, max efficiency, least water for a power target, and balanced.
  - **Constraints:** not OOD; electrical output ≤ 6 MW (registry rating, generator 0.96); cavitation-margin lower bound (−1.645σ) > 0; η < 1.
  - **Baseline:** the engine's constant-efficiency dispatch discharge at the same head, evaluated with the same surrogate. Differences inside the propagated uncertainty are not claimed as gains. Water per MWh is reported so that more power from more water is not mistaken for efficiency.
- **Multi-unit:** enumerates the number of running units and per-unit flows with the engine's shared penstock loss h = 2 m × (Q_tot/30)². It compares the result with an equal split at the same unit count and total water. The study is steady state, with no start-up, ramp or minimum up/down times.
- **Verification:** `POST /studies/{id}/verify` queues a CFD case at the candidate. The verdict compares solved with predicted values; a disagreement outside the 90 % interval rejects the candidate.

## 8. Engine efficiency provider (HF-D3)

The engine provider is an optional what-if input that replaces the constant turbine efficiency with a HydroFlow-derived efficiency curve. It is versioned by model ID, only available for models with `deployable = true`, and recorded in the run identity. Because the CFD efficiency is a runner hydraulic efficiency (section 4), the curve is **shape-only, anchored to the registry efficiency** (0.90 at the surrogate's best point). That anchoring is a documented assumption, not a CFD result. Default runs, DR-001/DR-002 behaviour and existing evidence are unchanged. Status: enabled only after a deployable model exists; see HYDROFLOW_VALIDATION.

## 9. Architecture

- **Worker (`services/hydroflow`):** FastAPI on port 8100, under compose profile `hydroflow`. It runs one job at a time and its data lives in the `hydroflow` volume. It has no database access and no credentials.
- **API:**
  - Routes are under `/api/hydroflow/*` and follow the global auth: viewers read, operators run, train, optimise and decide.
  - Persistence uses migrations `0011_hydroflow.sql` (cases, models, studies with decision fields) and `0012_hydroflow_field_models.sql` (field-model ids). Terminal case results and fields are archived to MinIO bucket `hydrogrid-hydroflow` once and are immutable.
  - The API mirrors worker state and falls back to `data/hydroflow-reference` when the worker is absent.
- **Web:** Phase 2 → HydroFlow tab (lazy-loaded). Views: overview, CFD cases, flow field (blade-to-blade planes, 3D runner, blade loading, meridional view, convergence and gates), AI model (scalar surrogate and field AI), hill chart (Q·opening or Q11·n11), optimise (with verification and human decision), multi-unit.
- **Central AI:** a read-only tool, `get_hydroflow_evidence`, summarises accepted and rejected cases, the best CFD efficiency, surrogate metrics against targets, and study verification and decision. It labels studies as recommendations requiring approval. It never runs CFD.

## 10. Limitations

Each limitation is stated in the UI and API.
- The runner is synthetic; the guide-vane calibration is synthetic.
- Only a single passage is modelled; frozen rotor; steady state.
- Thin blades; no casing, distributor or draft-tube losses (runner efficiency only).
- Coarse default mesh with high non-orthogonality; wall functions.
- Cavitation is a screening only; the surrogate is small-data.
- There is no field or measured validation of the runner. G0 benchmarks validate the solver set-up on canonical pipe flows only.
