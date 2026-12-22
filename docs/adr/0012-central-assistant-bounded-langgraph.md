# ADR 0012: Central assistant — deterministic plan, bounded evidence, one checked LLM synthesis

Date: 2026-12-22. Status: accepted (routine implementation decision under the B4–B8 brief). Extends
[ADR 0008](0008-m6-detection-inspection-and-deterministic-assistant.md) and the B1 LangGraph explanation. No
new service, provider or dependency.

## Context

B5–B7 asked for one assistant that answers several kinds of question. It must cover general engineering
knowledge and questions about a specific run: simulation state, assets, anomalies, forecasts, comparisons
and cross-phase effects. It must also:

- combine document retrieval with the engineering tools, and stay grounded when there is no LLM;
- keep conversation context bounded, with no mixing between runs and no future data in as-of analysis;
- label every statement by its kind;
- avoid unnecessary agent loops and repeated LLM calls.

`POST /api/assistant` (aiAssessment) is a published contract and stays unchanged.

## Decision

- **New flow, additive endpoints.** `app/ai/central.py`, exposed through `POST /api/assistant/ask`, which
  proxies to intelligence `/assistant/ask`. The B1 `/assistant/assess` flow is unchanged.
- **Deterministic control.**
  - Intent classification, entity extraction (asset codes, hours, phases, scenarios), routing and the tool
    plan are rules. Routes are `knowledge`, `run`, `combined` and `unanswerable`.
  - Because the plan is fixed before any model runs, text in a question or a retrieved document cannot
    choose tools or change limits. Planning costs no LLM call.
- **LangGraph** runs `classify → [knowledge] → [run] → number → synthesize`, with conditional edges and a
  recursion limit of 8. Per question, at most:
  - one knowledge search;
  - six evidence calls;
  - one LLM call.
- **Engineering numbers come only from the engine, the registry and the detectors.**
  - B6 adds three cross-phase tools over observable step records:
    - `get_cross_phase_summary`: P1 storage and rainfall, P2 water, P3 grid, P4 energy, and their
      couplings;
    - `get_pumping_energy_breakdown`: DR-001 per service and per stage, plus pumping energy for unaccounted
      water;
    - `get_outage_impact`: outage and load-shed hours with their water shortfalls.
  - Step fields are an allowlist, so leak volumes and injected events stay hidden.
  - Whole-run totals are cross-checked against the persisted run summary.
  - These tools are not in the aiAssessment `toolName` enum; that contract is untouched.
- **Labelled statements.** Every statement has one kind: `approved_knowledge`, `simulated_observation`,
  `calculated_result`, `forecast`, `detector_inference`, `llm_hypothesis` or `recommendation`. Each cites
  evidence IDs or chunk IDs, and the contract rejects any that are unsupported or unresolved.
  - Knowledge statements quote the sentences that best match the question and carry their document status.
  - Superseded and historical text appears only when the question asks about history.
- **LLM synthesis is optional and checked.**
  - The model sees only the numbered statements, wrapped as untrusted input, with 1-based hours.
  - It returns an answer, the statement IDs it used and at most three hypotheses.
  - The output is rejected, falling back to the deterministic answer, if it cites an unknown statement,
    contains a number that is not in the evidence, the question or the missing-evidence notes, or claims
    an action was taken.
  - Provider errors are never echoed.
- **Recommendations** come only from the deterministic M6 rules and always need human approval
  (`requires_human_approval`, `approval_required`). `actuation` is always `"none"`.
- **Context (B7).**
  - The API stores turns (migration 0005) and sends back the scope and intents of the last six turns, never
    earlier answers.
  - Follow-ups inherit the asset, hour or phase only from turns on the same run. Turns from another run are
    counted as isolated.
  - `as_of_step` limits every tool to completed hours up to the cutoff:
    - whole-run tools are refused;
    - an alarm still open at the cutoff keeps only its identity fields;
    - a requested hour later than the cutoff is clamped to it.

## Consequences

- Deterministic answers are terse but always grounded. LLM answers read better and are checked. The
  number check is conservative and can reject a correct paraphrase; B8 measures how often.
- Rule-based intents miss unusual phrasing. The answer then routes to knowledge-only, and the missing run
  evidence is reported rather than guessed.
- Runs persisted before DR-001 have no per-stage pumping data; the breakdown reports that as missing
  evidence.
