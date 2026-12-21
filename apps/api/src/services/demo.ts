import type { v1 } from "@hydrogrid/contracts";
import { transaction } from "../db/sql.js";
import { runAndPersist, runComparison, type Deps } from "./simulation.js";

export const RESET_PHRASE = "RESET HG-001 DEMO";

/**
 * Fixed demo set (spec 06 jury flow; closed-loop doc conditions). Comparisons only include modes that
 * actually differ in that scenario (tested): on the high-solar day hybrid releases like grid priority
 * because April storage is far above its seasonal target, so the headline is water vs grid; hybrid is
 * shown on the normal day. Drought and heavy rainfall are single runs because their safety rules
 * (conservation, controlled release) override every mode. IDs are deterministic, so seeding twice
 * changes nothing.
 */
export const DEMO_COMPARISONS: { key: string; title: string; request: v1.ComparisonRequest }[] = [
  { key: "export_vs_recirculation", title: "High solar: export vs recirculation", request: comparison("SCN-004", "2025-04-17T00:00:00Z", ["water_priority", "grid_priority"]) },
  { key: "normal_day", title: "Normal dry-season operation (all three automatic modes)", request: comparison("SCN-001", "2025-01-15T00:00:00Z", ["water_priority", "grid_priority", "hybrid"]) },
  { key: "evening_peak", title: "Evening electricity peak", request: comparison("SCN-005", "2025-01-15T00:00:00Z", ["water_priority", "grid_priority"]) },
];
const run = (scenario_id: v1.RunRequest["scenario_id"], start_utc: string): v1.RunRequest =>
  ({ schema_version: "1.0.0", scenario_id, dispatch_mode: "water_priority", duration_hours: 48, start_utc });
export const DEMO_RUNS: { key: string; title: string; request: v1.RunRequest }[] = [
  { key: "pipeline_leak", title: "Pipeline leakage (mandatory)", request: run("SCN-009", "2025-01-15T00:00:00Z") },
  { key: "drought", title: "Drought (conservation overrides every mode)", request: run("SCN-003", "2025-05-10T00:00:00Z") },
  { key: "heavy_rainfall", title: "Monsoon heavy rainfall (controlled release overrides every mode)", request: run("SCN-002", "2025-07-12T02:00:00Z") },
];

function comparison(scenario_id: v1.ComparisonRequest["scenario_id"], start_utc: string, modes: v1.ComparisonRequest["modes"]): v1.ComparisonRequest {
  return { schema_version: "1.0.0", scenario_id, start_utc, duration_hours: 48, modes };
}

export async function seedDemo(deps: Deps) {
  const comparisons = [];
  for (const item of DEMO_COMPARISONS) comparisons.push({ key: item.key, title: item.title, comparison_id: await runComparison(deps, item.request) });
  const runs = [];
  for (const item of DEMO_RUNS) {
    const { result } = await runAndPersist(deps, item.request);
    runs.push({ key: item.key, title: item.title, simulation_run_id: result.simulation_run_id });
  }
  return { comparisons, runs };
}

/** Delete derived simulation data only; the registry and migration history are untouched. */
export async function resetDemo(deps: Deps) {
  const deleted = await transaction(deps.pool, async client => {
    const count = async (sql: string) => (await client.query(sql)).rowCount ?? 0;
    const comparisonRuns = await count("DELETE FROM comparison_runs");
    const comparisons = await count("DELETE FROM comparisons");
    const metrics = await count("DELETE FROM metric_records");
    const steps = await count("DELETE FROM simulation_steps");
    const runs = await count("DELETE FROM simulation_runs");
    return { comparisons, comparison_runs: comparisonRuns, simulation_runs: runs, simulation_steps: steps, metric_records: metrics };
  });
  let event_published = true;
  try {
    await deps.events.publish("hydrogrid/HG-001/demo/reset", { event_type: "demo_reset", schema_version: "1.0.0", case_id: "HG-001",
      synthetic: true, deleted, published_at_utc: new Date().toISOString() });
  } catch (error) {
    event_published = false;
    deps.log.warn({ err: error }, "demo reset committed but event publication failed");
  }
  return { deleted, event_published };
}
