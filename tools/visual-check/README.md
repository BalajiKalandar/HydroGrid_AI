# Visual check (standalone headless browser)

Separate from the application stack on purpose: own Compose project (`hydrogrid-visual-check`), own
image (Playwright 1.49.1 + Chromium), no shared networks, volumes or services, and not referenced by
`docker-compose.yml`. It reaches the running app only through the host ports the app already
publishes (5173 web, 3001 API). Inside the container a small TCP forwarder maps `localhost:5173` and
`localhost:3001` to the host, so the browser loads the app exactly as a user does (same Host header,
CORS origin and API URL).

## Run

Start the app stack first (`docker compose up -d`), prepare data (Operations → Prepare demo), then
from the repository root:

```powershell
docker compose -f tools/visual-check/compose.yaml run --rm --build browser
```

Output (git-ignored) in `tools/visual-check/output/`: one screenshot per screen (Overview with the
Cesium map, P1–P4, Operations with the SCN-004 comparison, Central AI, cross-screen asset
selection) and `report.json`. The exit code is non-zero on console errors, page errors, failed
requests, HTTP >= 400, a Cesium WebGL error panel or a broken selection flow.

Options: `RUN_LABEL` (default `SCN-004 · Water priority`) and `HOUR` (default 8) select the run and
timeline hour, e.g. `docker compose -f tools/visual-check/compose.yaml run --rm -e HOUR=20 browser`.

Cesium renders with software WebGL (SwiftShader); this checks that the map draws, not GPU
performance. Remove everything with `docker compose -f tools/visual-check/compose.yaml down --rmi local`.
