# Development guide (single working directory, `main`)

From 2026-12-22, all development happens on `main` in one working directory. Frontend and backend are
usually changed by the same AI tool. This guide is the practical companion to [AGENTS.md](../AGENTS.md):
AGENTS.md holds the rules, and this page says how to work within them.

## 1. Before you change anything

1. **Read first.**
   - [AGENTS.md](../AGENTS.md) and [closed-loop.md](closed-loop.md): the safety and engineering rules.
   - The specification for your area in [docs/specifications](specifications/).
   - The relevant ADRs in [docs/adr](adr/), and any decision in [docs/decisions](decisions/).
   - [KNOWN_ISSUES.md](KNOWN_ISSUES.md).
2. **Sync.** Run `git pull --ff-only` on `main` and look at `git status`. Never discard someone else's
   uncommitted work.
3. **Scope.** Find out whether the change touches the engine, the contracts, the migrations or the UI;
   §4 lists what each needs.

## 2. Map of the code

| Area | Where | Notes |
|---|---|---|
| Shared contracts (Zod) | `packages/contracts/src/v1.ts` | The single API shape for web, api and tests. Change it **additively**. |
| API (Express, TypeScript) | `apps/api/src` | Owns persistence, validation and events. Routes are in `app.ts`, SQL is in `repositories/`. |
| Migrations | `apps/api/migrations/000N_*.sql` | Forward only and numbered. Never edit an applied migration; add a new one. |
| Intelligence (FastAPI, Python 3.11) | `services/intelligence/app` | Engine (`simulation/`, `phases/`), monitoring, forecasting, AI (`ai/`), RAG (`rag/`). |
| Synthetic data and configuration | `data/synthetic/config`, `services/intelligence/app/config*` | Everything is labelled synthetic. Parameters marked provisional stay provisional. |
| Web (React, Vite, Cesium, Three.js) | `apps/web/src` | Reads only the documented API, never the database or intelligence directly. |
| Acceptance and visual checks | `tools/acceptance`, `tools/visual-check`, `tools/frontend-stack` | Run against a running stack. |

**Data flow.**
- web → API → intelligence (simulation, forecasts, assistant).
- intelligence → API, over HTTP, to read persisted evidence (`API_URL`).
- The API persists everything; intelligence never writes to the database.

## 3. Running the system

```powershell
docker compose up -d --build           # web 5173, API 3001, intelligence 8000, db 5440, MinIO 9000/9001, MQTT 1883
```

- Source is copied into the images, not mounted, so **rebuild after every change** (`--build`).
- The first knowledge search after a rebuild builds the RAG index, which takes about 30–40 s.
- LLM: set `HG_LLM_PROVIDER` and `HG_LLM_MODEL`, plus the key, in the ignored `.env`. Everything works with
  `HG_LLM_PROVIDER=disabled`.
- **Isolated stacks for testing.** Use a separate compose project (`-p <name>`) and override file so a
  test never touches the main stack's data. Two exist already:
  - acceptance: `tools/acceptance/fresh.override.yaml`;
  - frontend checks: `tools/frontend-stack/compose.override.yaml`.
- From Git Bash, prefix `docker exec -w ...` and volume paths with `MSYS_NO_PATHCONV=1`.

## 4. Change checklist by area

**Engine or physics**
- Water and electricity must balance every hour; never weaken a residual check.
- Add tests for: both reservoir balances, the electricity balance, shortage, spill, pump fault, and full and
  empty storage.
- Run IDs depend on the code, so any engine change alters every run ID and number. Say so in
  BACKEND_API.md.
- A capacity or architecture change is **escalated** to the owner as a decision record (see
  `docs/decisions/DR-001-*`), never just implemented.

**Contracts and API**
- Only add optional fields or new endpoints; existing fields keep their meaning. Use deprecated aliases
  when renaming (DR-001 did this).
- Validate every intelligence response against the contract before persisting it.
- Add a migration for each schema change, and update the migration count asserted in
  `apps/api/tests/api.integration.test.ts`.

**AI and assistant**
- Engineering numbers come only from the engine, the registry or the detectors. Retrieval and the LLM never
  replace a calculation.
- Recommendations need human approval. There is no actuation path anywhere.
- Retrieved and user text is untrusted data.
- Tool plans stay deterministic and bounded; keep LLM calls to at most one per question.
- Never let tools see ground truth (`observable()` / `observable_step()` in `app/ai/evidence.py`).
- Add new documents to the knowledge index through `services/intelligence/app/rag/sources.json`, with the
  correct status. Mark superseded material explicitly.
- Re-run the B8 evaluation (`python -m app.ai.evaluation`) after any assistant change. Report the measured
  numbers; do not claim accuracy.

**Frontend**
- Consume only the documented endpoints in [BACKEND_API.md](BACKEND_API.md).
- Show statement kinds, document statuses, "synthetic" labels and approval requirements as the API gives
  them.
- Never render an execute or apply control for a recommendation.
- Check rendering with the visual check and the scripts in `tools/frontend-stack`.

## 5. Tests before every commit

```powershell
docker compose up -d --build --wait
docker compose exec intelligence python -m pytest -q -p no:cacheprovider          # engine, AI, RAG, evaluation
docker compose exec api pnpm test                                                  # API integration
docker compose exec -w /workspace api pnpm test:contracts                          # shared contracts
docker compose exec -w /workspace api pnpm build                                   # api + web type-check and build
docker compose exec -w /workspace/apps/web api pnpm test                           # UI logic
docker compose -f tools/visual-check/compose.yaml run --rm --build browser         # rendered UI
docker compose -f tools/acceptance/compose.yaml run --rm acceptance                # spec 06 acceptance
```

- The API integration tests create their own database (`hydrogrid_m3_test`). Their stubbed intelligence
  calls do not reach the main database.
- Run acceptance with the LLM disabled (`--env-file .env.example`) on an isolated stack. Criterion A10
  requires that path.
- The visual check needs the demo seeded first (Operations → Prepare demo, or one acceptance pass).
- Report failures as they are. Don't skip or weaken a test to make it pass.

## 6. Committing on `main`

- One commit per finished milestone or fix, with the tests passing. Use a clear subject, e.g.
  `feat(b9): ...` or `fix(web): ...`.
- **Never commit** `.env*` (except `.env.example`), keys, restricted data, `node_modules` or screenshots
  from private data.
- **Line endings:** Git has autocrlf and most working copies are CRLF. Keep each file's existing line
  endings.
- **Docs to update with the change:**
  - `BACKEND_PROGRESS.md` or `FRONTEND_PROGRESS.md`: what was done, tests, measured results;
  - `BACKEND_API.md`: any API change, written for whoever builds the UI;
  - `KNOWN_ISSUES.md`: open limits;
  - a new ADR for a medium or architectural decision.
- Push only after tests pass. A larger or risky change can still go on a short-lived branch and PR, at the
  owner's choice.

## 7. Known pitfalls (learned the hard way)

- **Hidden truth in step records.** Engine step records contain `active_events` and leak volumes. Read
  steps through `observable_step()` (an allowlist), never raw.
- **Runs persisted before DR-001** lack the pumping fields (`pumping_stages`, the new load keys). Code must
  report that as missing evidence, not show zero.
- **Hours.** Step indices are 0-based; anything shown to people or an LLM uses 1-based hours.
- **Ranking weights.** Status weights on reciprocal-rank scores must stay small tie-breakers (see ADR 0011),
  or opted-in historical results vanish.
- **Corporate TLS inspection** (e.g. Sophos) can break HTTPS to `anthropic.com`, `claude.com` or GitHub
  with certificate errors. Fix it with an IT exclusion or `NODE_EXTRA_CA_CERTS`, never by disabling
  certificate checks.
- **Git Bash path conversion.** Git Bash rewrites `/workspace` paths; use `MSYS_NO_PATHCONV=1`.

## 8. Where things are recorded

| Need | Document |
|---|---|
| Rules for agents | [AGENTS.md](../AGENTS.md) |
| What exists and its status | [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md), [BACKEND_PROGRESS.md](BACKEND_PROGRESS.md), [FRONTEND_PROGRESS.md](FRONTEND_PROGRESS.md) |
| API for the UI | [BACKEND_API.md](BACKEND_API.md) |
| Open limits | [KNOWN_ISSUES.md](KNOWN_ISSUES.md) |
| Decisions | [docs/adr](adr/), [docs/decisions](decisions/) |
| Assistant evaluation results | [docs/evaluation](evaluation/) |
| Docker details and endpoints | [HANDOVER.md](HANDOVER.md) |
