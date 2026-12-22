import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { v1 } from "@hydrogrid/contracts";
import type { Deps } from "./simulation.js";
import { publishRun } from "./simulation.js";
import { persistRun } from "../repositories/runs.js";
import { identicalInputs, persistComparison } from "../repositories/comparisons.js";
import { ProjectError, getVersion, scopedIntelligence } from "./projects.js";

/**
 * PostgreSQL-backed asynchronous simulation jobs (D5).
 *
 * Stages are real steps with real progress: validation → twin configuration → initialization → hourly simulation →
 * conservation verification → persistence → AI evidence preparation. Cancellation is honoured at every stage
 * boundary before persistence; the engine call itself is not interruptible and persistence is atomic, so a run is
 * either fully published or absent — never partially visible.
 */
export const STAGES = ["validation", "twin_configuration", "initialization", "hourly_simulation", "conservation_verification",
  "persistence", "ai_evidence"] as const;
export type JobKind = "run" | "comparison";
class Cancelled extends Error {}

export async function createJob(pool: pg.Pool, projectId: string, versionId: string, kind: JobKind, request: unknown, user: string | null) {
  const v = await getVersion(pool, versionId);
  if (!v || v.project_id !== projectId) throw new ProjectError(404, "Version not found for this project");
  const id = randomUUID();
  await pool.query(`INSERT INTO simulation_jobs (job_id, project_id, version_id, kind, request, status, stage, created_by)
                    VALUES ($1,$2,$3,$4,$5,'queued','queued',$6)`, [id, projectId, versionId, kind, JSON.stringify(request), user]);
  return id;
}

export async function getJob(pool: pg.Pool, jobId: string) {
  const { rows } = await pool.query("SELECT * FROM simulation_jobs WHERE job_id = $1", [jobId]);
  return rows[0] ?? null;
}

export async function listJobs(pool: pg.Pool, projectId: string, limit = 50) {
  const { rows } = await pool.query(
    `SELECT job_id, project_id, version_id, kind, request, status, stage, progress, error, result_run_ids, comparison_id, cancel_requested,
            created_by, created_at, started_at, finished_at, jsonb_array_length(logs) AS log_count
       FROM simulation_jobs WHERE project_id = $1 ORDER BY created_at DESC LIMIT $2`, [projectId, limit]);
  return rows;
}

export async function cancelJob(pool: pg.Pool, jobId: string) {
  const { rows } = await pool.query(
    `UPDATE simulation_jobs SET cancel_requested = true,
            status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
            finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
            stage = CASE WHEN status = 'queued' THEN 'cancelled' ELSE stage END
      WHERE job_id = $1 AND status IN ('queued','running') RETURNING status`, [jobId]);
  return rows[0]?.status ?? null;
}

export async function rerunJob(pool: pg.Pool, jobId: string, user: string | null) {
  const j = await getJob(pool, jobId);
  if (!j) throw new ProjectError(404, "Job not found");
  return createJob(pool, j.project_id, j.version_id, j.kind, j.request, user);
}

async function log(pool: pg.Pool, jobId: string, stage: string, message: string, progress?: number) {
  await pool.query(
    `UPDATE simulation_jobs SET stage = $2, logs = logs || jsonb_build_array(jsonb_build_object('at', now(), 'stage', $2::text, 'message', $3::text)),
            progress = COALESCE($4, progress) WHERE job_id = $1`, [jobId, stage, message, progress ?? null]);
}

async function checkCancel(pool: pg.Pool, jobId: string) {
  const { rows } = await pool.query<{ cancel_requested: boolean }>("SELECT cancel_requested FROM simulation_jobs WHERE job_id = $1", [jobId]);
  if (rows[0]?.cancel_requested) throw new Cancelled();
}

/** Execute one claimed job through every stage; never leaves a partially published run. */
export async function executeJob(deps: Deps, job: { job_id: string; project_id: string; version_id: string; kind: JobKind; request: Record<string, unknown> }) {
  const { pool } = deps;
  const id = job.job_id;
  const at = (i: number) => i / STAGES.length;
  try {
    await log(pool, id, "validation", "Checking the frozen project version and request", at(0));
    const version = await getVersion(pool, job.version_id);
    if (!version) throw new Error("Project version no longer exists");
    const modes: string[] = job.kind === "comparison" ? (job.request.modes as string[]) : [job.request.dispatch_mode as string];
    const scenarios = version.bundle ? ((version.bundle["config/scenarios.json"] as { scenarios: { scenario_id: string }[] }).scenarios.map(s => s.scenario_id)) : null;
    if (scenarios && !scenarios.includes(job.request.scenario_id as string)) throw new Error(`Scenario ${job.request.scenario_id} is not defined for this version`);
    await checkCancel(pool, id);

    await log(pool, id, "twin_configuration", version.bundle ? `Registering bundle ${String(version.bundle_sha256).slice(0, 12)}… with the engine` : "Built-in HG-001 configuration", at(1));
    const { client } = await scopedIntelligence(deps, job.version_id);
    await checkCancel(pool, id);

    await log(pool, id, "initialization", `Registry ${version.registry_dataset_version ?? "built-in"}; ${modes.length} dispatch mode(s)`, at(2));
    await checkCancel(pool, id);

    const results: v1.SimulationResult[] = [];
    for (const [i, mode] of modes.entries()) {
      await log(pool, id, "hourly_simulation", `Simulating ${job.request.duration_hours} h of ${job.request.scenario_id} in ${mode} mode (${i + 1}/${modes.length})`,
        at(3) + (i / modes.length) / STAGES.length);
      const req = {
        schema_version: "1.0.0", scenario_id: job.request.scenario_id, dispatch_mode: mode, duration_hours: job.request.duration_hours,
        start_utc: job.request.start_utc, ...(mode === "manual" ? { manual_pump_fraction: job.request.manual_pump_fraction } : {}),
        ...(job.request.ac_load_flow ? { ac_load_flow: true } : {}), ...(job.request.hydraulic_network ? { hydraulic_network: true } : {}),
        ...((job.request.extra_events as unknown[] | undefined)?.length ? { extra_events: job.request.extra_events } : {}),
      } as v1.RunRequest;
      results.push(await client.run(req));
      await checkCancel(pool, id);
    }

    await log(pool, id, "conservation_verification", "Checking per-step water and electricity conservation residuals", at(4));
    for (const r of results) {
      if (r.status !== "valid" || !(r.validation as { passed?: boolean }).passed) throw new Error(`Run ${r.simulation_run_id} failed physical validation`);
      const m = (r.validation as { max_abs_residual?: Record<string, number> }).max_abs_residual ?? {};
      await log(pool, id, "conservation_verification", `${r.dispatch_mode}: max residuals ` +
        Object.entries(m).map(([k, v]) => `${k.replace("residual_", "")}=${v.toExponential(1)}`).join(", "));
    }
    await checkCancel(pool, id);

    await log(pool, id, "persistence", "Persisting runs atomically (cancellation no longer possible)", at(5));
    const runIds: string[] = [];
    for (const r of results) {
      const { created } = await persistRun(pool, r, { projectId: job.project_id, versionId: job.version_id });
      runIds.push(r.simulation_run_id);
      await log(pool, id, "persistence", `${r.simulation_run_id} ${created ? "stored" : "already stored (identical deterministic run)"}`);
      if (created) void publishRun(deps, r);
    }
    let comparisonId: string | null = null;
    if (job.kind === "comparison") {
      comparisonId = await persistComparison(pool, job.request as v1.ComparisonRequest,
        results.map(r => ({ mode: r.dispatch_mode, runId: r.simulation_run_id })), identicalInputs(results), job.project_id);
    }

    await log(pool, id, "ai_evidence", "Evidence available to the project-scoped assistant: KPIs, steps, observations and anomalies", at(6));
    await pool.query(`UPDATE simulation_jobs SET status = 'completed', stage = 'completed', progress = 1, result_run_ids = $2, comparison_id = $3,
                        finished_at = now() WHERE job_id = $1`, [id, runIds, comparisonId]);
  } catch (error) {
    if (error instanceof Cancelled) {
      await pool.query(`UPDATE simulation_jobs SET status = 'cancelled', stage = 'cancelled', finished_at = now(),
                          logs = logs || jsonb_build_array(jsonb_build_object('at', now(), 'stage', 'cancelled', 'message', 'Cancelled by user before persistence'))
                        WHERE job_id = $1`, [id]);
      return;
    }
    const detail = (error as { detail?: unknown }).detail;
    const message = `${(error as Error).message}${detail ? ` — ${JSON.stringify(detail).slice(0, 600)}` : ""}`;
    await pool.query(`UPDATE simulation_jobs SET status = 'failed', error = $2, finished_at = now(),
                        logs = logs || jsonb_build_array(jsonb_build_object('at', now(), 'stage', stage, 'message', $2::text))
                      WHERE job_id = $1`, [id, message]);
  }
}

/** Poll for queued jobs (FOR UPDATE SKIP LOCKED). Single API process only: startup marks every running job as failed. Returns a stop function. */
export function startJobWorker(deps: Deps, intervalMs = 1500) {
  let stopped = false, busy = false;
  // Jobs left 'running' by a previous process cannot resume mid-engine-call: mark them failed so they can be rerun.
  void deps.pool.query(`UPDATE simulation_jobs SET status = 'failed', error = 'API restarted while the job was running; rerun it', finished_at = now()
                         WHERE status = 'running'`).catch(() => undefined);
  const tick = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      for (;;) {
        const { rows } = await deps.pool.query(
          `UPDATE simulation_jobs SET status = 'running', started_at = now(), stage = 'starting'
            WHERE job_id = (SELECT job_id FROM simulation_jobs WHERE status = 'queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
            RETURNING job_id, project_id, version_id, kind, request`);
        if (!rows.length || stopped) break;
        await executeJob(deps, rows[0]);
      }
    } catch (error) {
      deps.log.warn({ err: error }, "job worker tick failed");
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  return () => { stopped = true; clearInterval(timer); };
}
