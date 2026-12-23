import type pg from "pg";
import type { HydroflowCall } from "./hydroflow.js";
import type { Logger } from "pino";
import type { v1 } from "@hydrogrid/contracts";
import type { IntelligenceClient } from "../clients/intelligence.js";
import { runTopic, type EventPublisher } from "../events.js";
import type { ObjectStore } from "../storage.js";
import { registryLoaded, syncRegistry } from "../repositories/registry.js";
import { markPublished, persistRun, runKpis } from "../repositories/runs.js";
import { identicalInputs, persistComparison } from "../repositories/comparisons.js";

export type Deps = { pool: pg.Pool; intelligence: IntelligenceClient; events: EventPublisher; log: Logger; objects?: ObjectStore; uploads?: ObjectStore;
  hydroflow?: HydroflowCall; hydroflowObjects?: ObjectStore; hydroflowReference?: string };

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

/** Run each requested mode through the same persisted path, then record the comparison. */
export async function runComparison(deps: Deps, request: v1.ComparisonRequest) {
  const outcomes = [];
  for (const mode of request.modes) {
    outcomes.push(await runAndPersist(deps, {
      schema_version: "1.0.0", scenario_id: request.scenario_id, dispatch_mode: mode, duration_hours: request.duration_hours,
      start_utc: request.start_utc, ...(mode === "manual" ? { manual_pump_fraction: request.manual_pump_fraction } : {}),
      ...(request.extra_events?.length ? { extra_events: request.extra_events } : {}),
    }));
  }
  const identical = identicalInputs(outcomes.map(o => o.result));
  return persistComparison(deps.pool, request, outcomes.map(o => ({ mode: o.result.dispatch_mode, runId: o.result.simulation_run_id })), identical);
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
