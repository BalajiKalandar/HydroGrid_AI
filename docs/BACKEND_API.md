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
This is not an as-of forecast. LLM summaries are unverified interpretations even with valid citations.

Backend test API: `http://127.0.0.1:33001`; intelligence: `http://127.0.0.1:38000`.
Keep the frontend's independent stack until integration; no implicit repointing is required.
