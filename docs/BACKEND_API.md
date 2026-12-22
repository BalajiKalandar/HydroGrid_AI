# Backend API handoff

## B1 assistant — backward-compatible

Public: `POST /api/assistant`. Internal: `POST /assistant/assess`. Existing schema `1.0.0`.
No new required fields or endpoints. API still persists assessments and lists them through
`GET /api/runs/:runId/assessments`.

Example request (replace the illustrative UUID with a persisted run):

```json
{
  "question": "Explain the leak and its water-energy impact",
  "simulation_run_id": "892df58f-0000-4000-8000-000000000000",
  "step_index": 20
}
```

Response retains `v1.AiAssessment`. Example metadata fragment, not a full response:

```json
{
  "schema_version": "1.0.0",
  "generated_by": "langgraph_evidence_v1",
  "llm_used": true,
  "provenance": "ai_derived"
}
```

Render existing summary/findings/evidence/limitations. The LLM finding is always `hypothesis`;
its citation IDs are checked against retrieved evidence. Deterministic findings, constraints,
causes, confidence and approval-gated actions remain engineering-owned. Do not auto-execute actions.
Successful LLM results have distinct UUIDs: do not assume one assessment per question.

Fallback retains `generated_by: deterministic_rules_v1`, `llm_used: false`, `provenance: calculated`.
Provider errors add the limitation: "LLM unavailable or output rejected; deterministic evidence
assessment returned." Disabled-provider responses retain original behavior. Evidence-source HTTP
errors retain existing handling. No frontend provider or credential controls are needed.

The selected step is a view into a completed run; the assistant may cite run-wide history.
The assistant's `get_forecast` evidence is the causal forecast at the selected step; other evidence is run-wide. LLM summaries are unverified interpretations even with valid citations.

## B2 forecast — new endpoint, additive

`POST /api/runs/:runId/forecast` with body `{ "as_of_step": 23..71, "objective"?: "balanced" |
"water_security" | "grid_exchange", "dispatch_mode"?: mode, "manual_pump_fraction"?: 0..1 }`.
Response: `v1.ForecastResult` — `points` (24 hourly values for charts), `candidates` (per fixed mode:
feasibility, end storage, net export, pump energy, shortfalls, spill, residuals), `recommendation`
(`requires_human_approval: true`, `executable: false`), `limitations`, and `steps` (full engineering
trace, ~120 kB). Errors: 400 invalid body (including `as_of_step < 23`), 404 unknown run, 422
`insufficient_history` when the cutoff is beyond the run. Nothing is persisted or published.

Show it as a synthetic baseline issued at `issued_at_utc`, never as realized data; always display the
limitations and that the recommendation needs human approval. Do not offer an "apply" action.

## B3a AC load-flow verification — optional request flag, additive

`POST /api/runs` accepts `"ac_load_flow": true` (strict boolean; omitted or `false` keeps today's output
exactly). With it, each step record gains `ac` (`status` `solved` | `de_energised_grid_outage`,
`bus_voltage_pu`, `line_loading_fraction`, `transformer_loading_fraction`, `pcc_active_w` (positive =
import), `pcc_reactive_var`, `losses_w`, `violations[]`, `warnings[]`, `delta_vs_simplified`), the summary
gains `electrical_ac` (`v1.AcSummary`), and `solvers.electrical_ac_verification` names the solver.
A run whose AC solve does not converge is rejected like any invalid run; nothing is persisted.

Show AC values as a check on a provisional network, next to (not instead of) the simplified ledger:
import/export, losses and unserved load in KPIs still come from the simplified balance. Violations are
reported breaches, not actions; never present them as corrected.

## B3b hydraulic verification — optional request flag, additive

`POST /api/runs` accepts `"hydraulic_network": true` (strict boolean; combinable with `ac_load_flow`).
Each step gains `hydraulic` (`transmission` per destination: `flow_m3_s`, `gravity_pressure_m`,
`required_lift_m`, `pumping_power_w`, `velocity_m_s`; `service` per zone: `pressure_m`, `requested_m3_s`,
`delivered_m3_s`, `leak_m3_s`; `pumping_power_w` vs `simplified_pumping_power_w`; `violations[]`,
`warnings[]`, `delta_vs_simplified`). The summary gains `hydraulic` (`v1.HydraulicSummary`).
A non-converged solve rejects the run; nothing is persisted.

Show these as a check on a provisional network beside the simplified ledger. KPIs (delivery, shortfall,
pumping energy) still come from the simplified balance; never present hydraulic values as replacing them.

Backend test API: `http://127.0.0.1:33001`; intelligence: `http://127.0.0.1:38000`.
Keep the frontend's independent stack until integration; no implicit repointing is required.
