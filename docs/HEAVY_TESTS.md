# Heavy tests (run separately)

During fast development (DEVELOPMENT_GUIDE §5) only the quick checks run per commit. The suites below are
slow. Run them as a batch, for example before a release, a demo or a push of a large change, and record
results in the progress docs. Times are measured on the development laptop.

| # | Suite | Command (from `HydroGrid_AI/`) | Time | Covers |
|---|---|---|---|---|
| H1 | Full Python suite | `docker compose exec intelligence python -m pytest -q -p no:cacheprovider` | ~2 min | engine, conservation, AI, RAG, evaluation (242 tests) |
| H2 | API integration | `docker compose exec api pnpm test` | ~1 min | routes, persistence, MQTT (own test database) |
| H3 | Web unit tests | `docker compose exec -w /workspace/apps/web api pnpm test` | ~30 s | UI logic |
| H4 | Visual check | `docker compose -f tools/visual-check/compose.yaml run --rm --build browser` | ~2 min | 12 rendered screens; needs the demo seeded |
| H5 | Acceptance (main stack) | `docker compose -f tools/acceptance/compose.yaml run --rm acceptance` | ~3 min | spec 06, A1–A13 |
| H6 | Clean-start acceptance | `docker compose -p hydrogrid-fresh --env-file .env.example -f docker-compose.yml -f tools/acceptance/fresh.override.yaml up -d --build --wait`, then `docker compose -f tools/acceptance/compose.yaml run --rm -e WEB_PORT=15173 -e API_PORT=13001 -e ALLOW_RESET=true acceptance` | ~6 min | fresh volumes, LLM disabled (A10) |
| H7 | Assistant evaluation | see [docs/evaluation](evaluation/) | ~5 min | B8 grounding and refusal metrics |
| H8 | Full rebuild | `docker compose up -d --build --wait` | ~3 min | images, api + web type-check and build |

## After any isolated run

```powershell
docker compose -p hydrogrid-fresh -f docker-compose.yml -f tools/acceptance/fresh.override.yaml down -v --rmi local
docker compose -f tools/visual-check/compose.yaml down --rmi local
```

## Last full batch

| Date | Result |
|---|---|
| 2026-12-22 | H1 242 passed; H2 20/20; contracts 12/12; H3 18/18; H4 12 screens, 0 issues; H6 13/13 |

## Changes since the last full batch (run the heavy suites before trusting these)

Append one line per commit that skipped heavy tests, and clear the list after a full batch passes.

- 2026-12-22 R3/R5–R9 backend fixes (engine 1.1.1): only targeted pytest and endpoint smoke tests run.

- 2026-12-22 R1/R2 geography endpoints, F6 Central AI conversation UI, 3D terrain: type-check build, two new vitest files, endpoint smoke only.
- 2026-12-22 assistant follow-up intents and previous question; per-conversation turn queue; dev compose override: targeted pytest only.
- 2026-12-22 run CSV export: node:test web suite (25 pass) and type-check only.
- 2026-12-22 Ask Central AI deep links, printable run report: web node:test (27) and type-check only.
- 2026-12-22 assistant distinctive-term coverage guard: test_central, test_evaluation, live check of 5 questions; B8 evaluation not re-run.
- 2026-12-22 DR-002 service tanks (engine 1.2.0): full pytest, contracts and type-checks run; acceptance, visual check and B8 not re-run.
- 2026-12-22 tank levels in asset panel and run report: web type-check and node:test (27) only.
