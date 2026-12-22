# Seven-minute jury demo (spec 06 flow)

For the presenter. Every number below was re-measured after DR-001 (water pumping energy from the real
lift) by the acceptance run of 2026-12-22 on the synthetic HG-001 case; say "synthetic" and "simulated" out loud — nothing here is a real plant.

## Before the jury (10 minutes earlier)

1. Start Docker Desktop, then `docker compose up -d`; wait until `http://127.0.0.1:3001/api/ready` shows `"ready":true`.
2. Open http://127.0.0.1:5173 (Chrome, window ≥ 1600 px wide). Wait for the first load (~20 s, Cesium).
3. Operations → **Prepare demo** (≈6 s; also warms the engine). If a previous rehearsal left extra
   runs: **Reset demo…**, type `RESET HG-001 DEMO` (deletes all saved runs, keeps assets and images).
4. If any Inspection tab is empty: click **Load synthetic inspection set** once.
5. Optional confidence check: `docker compose -f tools/visual-check/compose.yaml run --rm browser` → `issues: 0`.
6. In the run selector pick **SCN-004 · Water priority**; set the timeline to hour 8 (12:30 IST).

## Flow

| Time | Screen | Do | Say |
|---|---|---|---|
| 0:00–0:30 | Overview | Point at the banner | Fictional Maharashtra case HG-001: two reservoirs, 12 MW hydro, 8 MW AC floating solar, 10 MW return pumps, 50,000 people. Synthetic data, simulation only, no actuation. |
| 0:30–1:15 | Overview map | Click the return pipeline, then the main transformer; drag the timeline | 84 registered assets in four phases. The map is driven by the hourly engine: orange pipeline = water pumped back uphill (11 m³/s at this hour), labels show storage and grid import. One click selects the asset on every screen. |
| 1:15–2:15 | P1 → P2 → P3 → P4 | Monitoring tabs; on P3 click a box on the single-line diagram | One engine, four phase views of the same run. Water and electricity balances close every hour (residuals ~1e-8 m³ and ~1e-9 W). P3 is a simplified active-power balance — we say so on screen; no AC load-flow claim. |
| 2:15–4:15 | Operations | Saved comparisons → **SCN-004 · Water priority vs Grid priority** | Same day, same water, same sun — only the dispatch rule differs. **Water priority** pumped **550,173 m³** uphill using **95.9 MWh** of solar output; that water can regenerate about **63.8 MWh** → it imports 371.5 MWh net and ends with **5.23 MCM more water** upstream. **Grid priority** releases hydro and **exports 217.0 MWh** but drains the upper reservoir. Water pumping to treatment, tanks and fields is charged from the real terrain lift (~1.2 MW). Pumped storage loses energy: nominal round trip **~63.8 %** (177.2 MWh to lift 1 MCM, 113.0 MWh back); external energy is always needed — no perpetual motion. |
| 4:15–5:15 | P4 Water → Anomalies | Select **SCN-009 · Water priority**, hour 21 | A pipeline leak was injected at hour 13 — the detector never sees that. It only reads the zone's simulated flow meter: inflow jumps 87 % above design demand, alarm raised **1 hour after onset**, leak rate estimated within **0.4 %** (acceptance A9), zero false alarms. Impact: +2,728 m³ extra withdrawal and +1,447 kWh pumping, customers still fully supplied. Map now shows "Leak alarm". |
| 5:15–6:30 | Central AI | Click **Are we losing water anywhere?** | The assistant answers only from evidence tools: confirmed finding with evidence IDs, cause labelled a *hypothesis* (location in the zone unknown), cross-phase impact, one action that needs human approval. It never sees the injected leak, and it runs without any LLM — a model can be added later behind the same tools. |
| 6:30–7:00 | Overview | — | Results: 13/13 acceptance checks on a clean start; mandatory scenarios normal, high solar and leak, plus transformer overload and drought. Limits: synthetic, provisional parameters, rule-based detection, no LLM yet. |

## If something goes wrong

- Page blank or stale: reload; check `/api/ready`. Engine or API down: `docker compose up -d`.
- A run or comparison is missing: Operations → **Prepare demo** (idempotent, ~6 s).
- Everything confused: **Reset demo…** with the phrase, then continue from the flow.
- Backup evidence without the UI: `docs/ACCEPTANCE.md` and the screenshots in
  `tools/visual-check/output/`.
