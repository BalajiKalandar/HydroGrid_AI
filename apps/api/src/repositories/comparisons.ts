import type pg from "pg";
import type { v1 } from "@hydrogrid/contracts";
import { insertRows, transaction } from "../db/sql.js";
import { canonicalJson, uuidv5 } from "../lib/ids.js";

/** Modes are comparable only if they share initial state, forcing, input hashes and engine code. */
export function identicalInputs(results: v1.SimulationResult[]): boolean {
  const key = (r: v1.SimulationResult) => JSON.stringify([r.initial_state, r.input_hashes, r.code_sha256, r.engine_version, r.forcing_ref,
    r.start_utc, r.duration_hours, r.scenario_id, r.steps.map(s => [s.timestamp_utc, s.natural_inflow_m3, s.rainfall_mm, s.poa_w_m2])]);
  return results.every(r => key(r) === key(results[0]));
}

/** Deterministic: the same request over the same runs is the same comparison (idempotent replays). */
export function comparisonId(request: v1.ComparisonRequest, runs: { mode: string; runId: string }[]): string {
  return uuidv5(`comparison/${canonicalJson({ request, runs: runs.map(r => [r.mode, r.runId]) })}`);
}

export async function persistComparison(pool: pg.Pool, request: v1.ComparisonRequest, runs: { mode: string; runId: string }[], identical: boolean) {
  const id = comparisonId(request, runs);
  await transaction(pool, async client => {
    const inserted = await client.query(
      "INSERT INTO comparisons (comparison_id, request, identical_inputs) VALUES ($1, $2, $3) ON CONFLICT (comparison_id) DO NOTHING",
      [id, JSON.stringify(request), identical]);
    if (inserted.rowCount) {
      await insertRows(client, "comparison_runs", ["comparison_id", "dispatch_mode", "simulation_run_id"], runs.map(r => [id, r.mode, r.runId]));
    }
  });
  return id;
}

/** Runs are returned in the requested mode order; the first mode is the comparison baseline. */
export async function getComparison(pool: pg.Pool, id: string) {
  const head = await pool.query("SELECT comparison_id, request, identical_inputs, created_at FROM comparisons WHERE comparison_id = $1", [id]);
  if (!head.rowCount) return null;
  const { rows } = await pool.query(
    `SELECT cr.dispatch_mode, r.simulation_run_id, r.kpis, r.summary->'flags' AS flags
       FROM comparison_runs cr JOIN simulation_runs r USING (simulation_run_id) JOIN comparisons c USING (comparison_id)
      WHERE cr.comparison_id = $1
      ORDER BY array_position(ARRAY(SELECT jsonb_array_elements_text(c.request->'modes')), cr.dispatch_mode)`, [id]);
  return { ...head.rows[0], runs: rows };
}

export async function listComparisons(pool: pg.Pool, limit: number) {
  const { rows } = await pool.query(
    `SELECT comparison_id, request->>'scenario_id' AS scenario_id, request->'modes' AS modes, (request->>'duration_hours')::int AS duration_hours,
            request->>'start_utc' AS start_utc, identical_inputs, created_at
       FROM comparisons ORDER BY created_at DESC LIMIT $1`, [limit]);
  return rows;
}
