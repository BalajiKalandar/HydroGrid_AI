# HydroFlow guide

HydroFlow is the CFD and AI lab for the Phase 2 hydro units. Open it from **Phase 2 → HydroFlow**. Read [HYDROFLOW_SPECIFICATION](specifications/HYDROFLOW_SPECIFICATION.md) for the method and its limits, and [HYDROFLOW_VALIDATION](HYDROFLOW_VALIDATION.md) for the evidence.

## Running it

Without the worker, the tab shows the precomputed reference pack (badge **CFD reference pack**). Reading results, flow fields, the model and the hill chart all work. Running cases, training and optimising need the worker.

Start the worker (OpenFOAM v2506, 4 CPU / 6 GB, one job at a time):

```bash
docker compose --profile hydroflow up -d hydroflow            # production compose
docker compose -f docker-compose.yml -f tools/dev/compose.dev.yaml --profile hydroflow up -d hydroflow   # dev stack
```

Stop it with `docker compose stop hydroflow`. Its data stays in the `hydroflow` volume. The rest of the stack never depends on it.

## Workflow

1. **CFD cases.** Queue a case (Q, guide-vane opening, mesh level) or a batch of 8 Sobol design-of-experiments (DOE) cases. A coarse (level 0) case of 1,500 iterations took about 5 minutes on the owner's 4-thread budget (measured: 315 s); finer meshes and longer runs scale up from there. Status moves through queued → running (with stage and iteration) → accepted / rejected / failed. A **rejected** case solved but failed a convergence gate; hover the status to see which. Rejected cases are kept for transparency and are never used to train the surrogate.
2. **Flow field.** Open an accepted case. Panels:
   - **Blade-to-blade planes** at 10/50/90 % span, showing static pressure, relative velocity |w| or absolute velocity |c|, with optional relative-velocity vectors. The periodic passage is replicated three times for display.
   - **3D runner** coloured by blade pressure (drag to orbit).
   - **Blade loading** on both faces.
   - **Meridional average.**
   - **Convergence histories and the gate table.**
3. **AI model.** Train on the accepted DOE cases. The card shows test metrics against the targets declared before training, the interpolation baseline, interval coverage and the OOD rule. *Exploratory* means at least one target was missed. Such a model can still be used to explore, but not to feed the engine.
   - **Field AI** (below the surrogate card) trains a POD + Gaussian-process baseline on the solved pressure planes and shows each held-out test case as *CFD solved* next to *AI field estimate*, on the same colour range, with its error. It is a display and exploration aid only; it never feeds the optimiser or the engine.
4. **Hill chart.** Shows surrogate efficiency over (Q, opening) with constant-runner-head lines; white circles are CFD-solved points. Hatched cells are outside the trained support, so no prediction is drawn there. The Q11 · n11 toggle shows unit quantities.
5. **Optimise.** Pick the runner head and an objective. The result compares the candidate with the engine's constant-efficiency dispatch at the same head, with uncertainty and water per MWh. Then:
   - **Verify candidate with CFD** queues an independent solve. The verdict is either *independently CFD checked* or *CFD check disagrees: candidate rejected*.
   - **Human decision:** accept for engineering review, or reject, with a reason. Nothing is sent to equipment.
6. **Multi-unit.** Splits the available water between identical units sharing the penstock (engine loss model) and compares the result with an equal split.

## Reading the numbers

- **Efficiency here is a runner hydraulic efficiency.** It does not include casing, distributor, draft-tube, leakage or mechanical losses, so it is higher than a complete-machine efficiency. The engine uses 0.90 × 0.96 for the whole unit.
- **A difference inside the stated uncertainty is not a gain.**
- **The geometry and the guide-vane calibration are synthetic** (owner-approved assumptions). The runner is not a manufacturer design.
- **Ask Central AI** about CFD, the runner, the hill chart or the surrogate. It answers from the persisted HydroFlow records and labels studies as recommendations that need approval.

## Refreshing the reference pack

After a DOE batch and training on the dev stack:

```bash
docker compose -f docker-compose.yml -f tools/dev/compose.dev.yaml --profile hydroflow exec hydroflow \
  python3 -m hydroflow.pack /data /tmp/pack
docker cp "$(docker compose ps -q hydroflow)":/tmp/pack/. data/hydroflow-reference/
```

The pack contains only solved cases, model summaries with a precomputed hill grid, and precomputed studies. It holds no credentials and no plant data.
