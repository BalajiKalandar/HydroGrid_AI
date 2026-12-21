import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { v1 } from "@hydrogrid/contracts";
import { insertRows, transaction } from "../db/sql.js";

/** Modes are comparable only if they share initial state, forcing, input hashes and engine code. */
export function identicalInputs(results: v1.SimulationResult[]): boolean {
  const key = (r: v1.SimulationResult) => JSON.stringify([r.initial_state, r.input_hashes, r.code_sha256, r.engine_version, r.forcing_ref,
    r.start_utc, r.duration_hours, r.scenario_id, r.steps.map(s => [s.timestamp_utc, s.natural_inflow_m3, s.rainfall_mm, s.poa_w_m2])]);
  return results.every(r => key(r) === key(results[0]));
}

export async function persistComparison(pool: pg.Pool, request: v1.ComparisonRequest, runs: { mode: string; runId: string }[], identical: boolean) {
  const comparisonId = randomUUID();
  await transaction(pool, async client => {
    await client.query("INSERT INTO comparisons (comparison_id, request, identical_inputs) VALUES ($1, $2, $3)",
      [comparisonId, JSON.stringify(request), identical]);
    await insertRows(client, "comparison_runs", ["comparison_id", "dispatch_mode", "simulation_run_id"],
      runs.map(r => [comparisonId, r.mode, r.runId]));
  });
  return comparisonId;
}

export async function getComparison(pool: pg.Pool, comparisonId: string) {
  const head = await pool.query("SELECT comparison_id, request, identical_inputs, created_at FROM comparisons WHERE comparison_id = $1", [comparisonId]);
  if (!head.rowCount) return null;
  const { rows } = await pool.query(
    `SELECT c.dispatch_mode, r.simulation_run_id, r.kpis, r.summary->'flags' AS flags
       FROM comparison_runs c JOIN simulation_runs r USING (simulation_run_id)
      WHERE c.comparison_id = $1 ORDER BY c.dispatch_mode`, [comparisonId]);
  return { ...head.rows[0], runs: rows };
}
