import type pg from "pg";
import type { Logger } from "pino";
import type { v1 } from "@hydrogrid/contracts";
import type { IntelligenceClient } from "../clients/intelligence.js";
import { runTopic, type EventPublisher } from "../events.js";
import { registryLoaded, syncRegistry } from "../repositories/registry.js";
import { markPublished, persistRun, runKpis } from "../repositories/runs.js";

export type Deps = { pool: pg.Pool; intelligence: IntelligenceClient; events: EventPublisher; log: Logger };

export async function ensureRegistry(deps: Deps) {
  if (await registryLoaded(deps.pool)) return { status: "already_loaded" as const };
  return syncRegistry(deps.pool, await deps.intelligence.registry());
}

/**
 * Run the engine, persist the validated result atomically, then publish the event (never before
 * commit). A publication failure leaves a persisted run with event_published_at NULL for retry.
 */
export async function runAndPersist(deps: Deps, request: v1.RunRequest) {
  await ensureRegistry(deps); // metric records reference registry assets
  const result = await deps.intelligence.run(request);
  const { created } = await persistRun(deps.pool, result);
  const event_published = created ? await publishRun(deps, result) : undefined;
  return { result, created, event_published };
}

export async function publishRun(deps: Deps, result: Pick<v1.SimulationResult, "simulation_run_id" | "scenario_id" | "dispatch_mode" | "start_utc" | "end_utc">
  & { kpis?: unknown; summary?: v1.SimulationResult["summary"]; steps?: v1.SimulationResult["steps"]; step_seconds?: number }): Promise<boolean> {
  try {
    await deps.events.publish(runTopic(result.simulation_run_id), {
      event_type: "simulation_run_persisted", schema_version: "1.0.0", case_id: "HG-001", provenance: "calculated", synthetic: true,
      simulation_run_id: result.simulation_run_id, scenario_id: result.scenario_id, dispatch_mode: result.dispatch_mode,
      start_utc: result.start_utc, end_utc: result.end_utc, published_at_utc: new Date().toISOString(),
      kpis: result.kpis ?? (result.summary && result.steps ? runKpis(result as v1.SimulationResult) : undefined),
    });
    await markPublished(deps.pool, result.simulation_run_id);
    return true;
  } catch (error) {
    deps.log.warn({ err: error, run: result.simulation_run_id }, "run persisted but event publication failed; retry via POST /api/runs/:id/publish");
    return false;
  }
}
