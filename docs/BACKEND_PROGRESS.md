# Backend and intelligence progress

Branch: `feature/backend-intelligence`. Scope: API, intelligence, contracts, synthetic data and migrations.
No frontend source edits. Shared B1 dependency/configuration changes were explicitly approved by the user.
Existing M0–M7 acceptance remains intact; the original acceptance report is historical, not rerun here.

## B1 — optional LLM integration (2026-12-22)

Implemented server-side Anthropic (user selection), OpenAI and OpenAI-compatible adapters. Disabled by
default, configurable model ID, no credentials in API payloads. The existing assistant route uses LangChain
tools and a three-node LangGraph: plan, retrieve, explain. All 12 evidence tools have strict argument
schemas. Limits: two model calls, four selected tool calls, one model-selected non-persisted setpoint evaluation,
1,800 output tokens per call, 90,000 serialized evidence characters. Provider timeout is 15 seconds
(configurable 1–30), no retries. Evidence HTTP timeouts remain separate; no global deadline is claimed.

LLM output adds a summary and cited hypothesis. Deterministic findings, causes, constraints, confidence
and approval-gated actions remain authoritative. No persistence or actuation tool is exposed. Unknown
tools, invalid arguments/citations, excessive calls, missing dependencies/credentials and provider
errors return the deterministic assessment with a fallback limitation. Provider exception text is
never returned/logged. Successful LLM assessments use unique IDs to preserve history.

The assistant is retrospective across a completed run; selecting a step is not an as-of cutoff.
Citations establish evidence identity, not factual truth. LLM explanations remain unverified.
No new service, pgvector, migration, executable LLM action or engineering solver change.

### Tests

Isolated project `hydrogrid-backend-b1`: API 33001, intelligence 38000, PostGIS 35440,
MinIO 39000/39001, MQTT 31883; separate project volumes including generated data.

- Final locked-image Python suite: **102 passed** (original 87 plus 15 B1 cases), two existing Rasterio warnings.
- API integration **15 passed** on isolated PostGIS/MinIO/MQTT/intelligence; contracts **8 passed**.
- API TypeScript and existing web production builds passed; no frontend source changed.
- Anthropic adapter protocol test passed using actual ChatAnthropic tool binding and structured
  response parsing with a scripted SDK response (no network inference).
- No-AI-dependency image: **10 assistant/health tests passed**. Existing web logic: **7 passed**.
- Shared locked-image Docker build/start passed. End-to-end no-LLM API request: two findings,
  six evidence references, assessment persisted and retrieved through the API.
- Live Anthropic inference: verified 2026-12-22 with `claude-sonnet-5-5` (see below).

### Live verification (2026-12-22)

The first live request fell back to the deterministic answer. Planning (tool selection) worked; the
explanation step failed because LangChain's default `with_structured_output` method forces a tool call,
which current Claude models (Sonnet 5.5, Opus 5.5, Fable 5.1/5.2) reject; the model answered without the
tool and LangChain raised `OutputParserException`. Fix: `method='json_schema'` (native structured output,
`output_config.format`; already LangChain's OpenAI default). The adapter protocol test now asserts no
`tool_choice` and a `json_schema` output format on the explanation request, with a text JSON reply.

Built from the committed B1 tree only (uncommitted B2 forecast work excluded), isolated project
`hydrogrid-backend-b1`, key only in the intelligence container:

- Two live questions on the persisted SCN-009 leak run (leak impact at step 20; storage/balance/spill at
  step 10): `llm_used: true`, `generated_by: langgraph_evidence_v1`, 10.8–16.1 s end to end, three findings
  each (LLM finding `hypothesis`), every citation resolved to retrieved evidence, no fallback limitation.
  Both assessments persisted and listed. The model kept detector inferences separate from observations and
  stated that the leak's energy share is not quantifiable from the evidence rather than inventing one.
- No key text in responses or in API/intelligence container logs.
- Sequential reruns after the live requests: Python **102 passed**, API integration **15 passed**,
  contracts **8 passed**, workspace build passed.
- Not measured: answer quality across a question set, latency distribution, or cost per request. Two live
  requests are a protocol check, not an evaluation. Provider errors remain unlogged by design, so diagnosing
  future fallbacks needs an out-of-band reproduction like the one used here.

Do not run live smoke requests concurrently with API integration tests on the same test broker:
the existing MQTT subscriber consumes every run topic while recreating its throwaway database.
One concurrent smoke run caused two integration failures; the sequential rerun is the final result.
The development/frontend brokers and databases were never used for these tests.

### Dependencies and approved shared integration

The user approved shared B1 changes on 2026-12-22. The intelligence AI extra now pins LangChain 1.7.1,
LangGraph 1.3.5, langchain-anthropic 1.9.2 and langchain-openai 1.8.11. `uv.lock` was regenerated with
uv 0.11.16/Python 3.11; unused langchain-postgres/pypdf extras and their unused dependencies were removed
(pgvector remains deferred). Docker installs the locked AI extra. The temporary test requirements file
and runtime installation command were removed; isolated testing now uses the shared build unchanged.

Integration files changed with approval:

1. `services/intelligence/pyproject.toml` and `uv.lock`.
2. `infrastructure/docker/intelligence.Dockerfile`: `uv sync --locked --extra ai`.
3. `docker-compose.yml` and `.env.example`: optional provider/model/timeout and server-side keys,
   only injected into intelligence. `LLM_API_KEY` is retained as a documented unused legacy variable.

No pnpm change is needed. User delegated model selection: default `claude-sonnet-5-5`, chosen for
bounded tool use and explanation based on [Anthropic's Sonnet documentation](https://platform.claude.com/docs/en/models/sonnet-5-5/overview).
This is a provisional suitability choice, not a popularity or HydroGrid accuracy claim. Other providers
must set their own model ID explicitly. For a live test, set `ANTHROPIC_API_KEY`, `HG_LLM_MODEL` and
`HG_LLM_PROVIDER=anthropic` in ignored `.env.backend-test`. Never commit or display its contents.

```powershell
docker compose --env-file .env.backend-test -p hydrogrid-backend-b1 -f docker-compose.yml -f services/intelligence/testing/backend.override.yaml up -d --build --wait api
docker exec hydrogrid-backend-b1-intelligence-1 python -m pytest -q
docker exec hydrogrid-backend-b1-api-1 pnpm test
docker exec -w /workspace hydrogrid-backend-b1-api-1 pnpm test:contracts
docker exec -w /workspace hydrogrid-backend-b1-api-1 pnpm build
```

Frontend handoff: [BACKEND_API.md](BACKEND_API.md). References:
[LangChain Anthropic](https://docs.langchain.com/oss/python/integrations/chat/anthropic),
[LangChain OpenAI](https://docs.langchain.com/oss/python/integrations/chat/openai),
[LangGraph StateGraph](https://reference.langchain.com/python/langgraph/graph/state/StateGraph).

## Next milestones

- B1: complete; live Anthropic inference verified 2026-12-22 (`claude-sonnet-5-5`).
- B2: causal 24-hour forecasts and constraint-aware dispatch recommendations, with future-erasure tests.
- B3: opt-in AC and hydraulic solvers, independent numerical/convergence checks, explicit fallbacks.
