import type pg from "pg";
import type { v1 } from "@hydrogrid/contracts";
import { insertRows, transaction } from "../db/sql.js";

const json = (value: unknown) => JSON.stringify(value);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Comparison KPIs (spec 05): net export/import, pump energy, returned water, recoverable energy, storage, demand fulfilment. */
export function runKpis(result: v1.SimulationResult) {
  const e = result.summary.energy_wh as Record<string, number>;
  const w = result.summary.water_m3 as Record<string, number | Record<string, number>>;
  const delivered = w.delivered as Record<string, number>;
  const shortfall = w.shortfall as Record<string, number>;
  const electricalDemandWh = sum(result.steps.map(s => sum(Object.values(s.load_demand_w)))) * result.step_seconds / 3600;
  const waterTarget = sum(Object.keys(delivered).map(k => delivered[k] + shortfall[k]));
  return {
    import_wh: e.import, export_wh: e.export, net_export_wh: e.net_export,
    hydro_generation_wh: e.hydro_generation, solar_generation_wh: e.solar_generation,
    return_pump_consumption_wh: e.return_pump_consumption,
    pumped_from_lower_m3: w.pumped_from_lower as number,
    returned_to_upper_m3: w.returned_to_upper as number, in_transit_to_upper_m3: w.in_transit_to_upper_at_end as number,
    recoverable_from_pumped_water_wh: e.recoverable_from_pumped_water_estimate,
    upper_final_m3: result.summary.storage_m3.upper_final, lower_final_m3: result.summary.storage_m3.lower_final,
    unserved_electricity_wh: e.unserved_total,
    electrical_demand_fulfilment: electricalDemandWh > 0 ? 1 - e.unserved_total / electricalDemandWh : 1,
    water_shortfall_m3: sum(Object.values(shortfall)),
    water_demand_fulfilment: waterTarget > 0 ? sum(Object.values(delivered)) / waterTarget : 1,
    upper_spill_m3: w.upper_spill as number, lower_spill_downstream_m3: w.lower_spill_downstream as number,
  };
}
export type RunKpis = ReturnType<typeof runKpis>;

/**
 * Persist run, steps and metric records atomically. Run IDs are deterministic (request + inputs + code),
 * so re-submitting an identical request returns the stored run instead of duplicating it.
 */
export type RunScope = { projectId: string; versionId: string };
export const BUILTIN_SCOPE: RunScope = { projectId: "6f1c9d2e-0001-5000-8000-000000000001", versionId: "6f1c9d2e-0001-5000-8000-0000000000a1" };

export async function persistRun(pool: pg.Pool, result: v1.SimulationResult, scope: RunScope = BUILTIN_SCOPE): Promise<{ created: boolean }> {
  return transaction(pool, async client => {
    const inserted = await client.query(
      `INSERT INTO simulation_runs (simulation_run_id, case_id, dataset_version, scenario_id, scenario_name, dispatch_mode,
         manual_pump_fraction, start_utc, end_utc, duration_hours, step_seconds, status, provenance, engine_version, code_sha256,
         input_hashes, forcing_ref, solvers, request, initial_state, final_state, summary, kpis, validation, limitations, project_id, version_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
       ON CONFLICT (simulation_run_id) DO NOTHING RETURNING simulation_run_id`,
      [result.simulation_run_id, result.case_id, result.dataset_version, result.scenario_id, result.scenario_name, result.dispatch_mode,
        result.manual_pump_fraction, result.start_utc, result.end_utc, result.duration_hours, result.step_seconds, result.status,
        result.provenance, result.engine_version, result.code_sha256, json(result.input_hashes), result.forcing_ref, json(result.solvers),
        json(result.request), json(result.initial_state), json(result.final_state), json(result.summary), json(runKpis(result)),
        json(result.validation), json(result.limitations), scope.projectId, scope.versionId]);
    if (!inserted.rowCount) {
      // Runs persisted before M6 have no monitoring data; backfill it atomically (identity is unchanged).
      const has = await client.query("SELECT 1 FROM sensor_observations WHERE simulation_run_id = $1 LIMIT 1", [result.simulation_run_id]);
      if (!has.rowCount && result.observations?.length) await persistMonitoring(client, result);
      return { created: false };
    }
    await insertRows(client, "simulation_steps",
      ["simulation_run_id", "step_index", "timestamp_utc", "interval_end_utc", "upper_storage_end_m3", "lower_storage_end_m3",
        "hydro_power_w", "solar_ac_w", "pump_power_w", "import_w", "export_w", "unserved_w", "record"],
      result.steps.map(s => [result.simulation_run_id, s.step_index, s.timestamp_utc, s.interval_end_utc, s.upper_storage_end_m3,
        s.lower_storage_end_m3, s.hydro_power_w, s.solar_ac_w, s.pump_power_w, s.import_w, s.export_w,
        sum(Object.values(s.load_unserved_w)), json(s)]));
    const metrics = result.metric_records ?? [];
    if (metrics.length) {
      await insertRows(client, "metric_records",
        ["simulation_run_id", "asset_id", "step_index", "timestamp_utc", "metric_code", "value", "unit", "quality_flag", "provenance",
          "case_id", "scenario_id", "dataset_version", "schema_version"],
        metrics.map(m => [m.simulation_run_id, m.asset_id, m.step_index, m.timestamp_utc, m.metric_code, m.value, m.unit, m.quality_flag,
          m.provenance, m.case_id, m.scenario_id, m.dataset_version, m.schema_version]));
    }
    if (result.observations?.length) await persistMonitoring(client, result);
    return { created: true };
  });
}

/** Observations (L4), detector anomalies and their evaluation, in the caller's transaction. */
async function persistMonitoring(client: pg.PoolClient, result: v1.SimulationResult) {
  await insertRows(client, "sensor_observations",
    ["observation_id", "simulation_run_id", "sensor_id", "asset_id", "step_index", "timestamp_utc", "received_at_utc", "sequence_number",
      "metric_code", "observed_value", "unit", "quality_flag", "provenance", "dataset_version"],
    (result.observations ?? []).map(o => [o.observation_id, o.simulation_run_id, o.sensor_id, o.asset_id, o.step_index, o.timestamp_utc,
      o.received_at_utc, o.sequence_number, o.metric_code, o.observed_value, o.unit, o.quality_flag, o.provenance, o.dataset_version]));
  const anomalies = result.anomalies ?? [];
  if (anomalies.length) {
    await insertRows(client, "anomalies",
      ["anomaly_id", "simulation_run_id", "asset_id", "phase_id", "category", "anomaly_type", "severity", "start_step", "end_step",
        "detected_step", "onset_utc", "detected_utc", "end_utc", "confidence", "record"],
      anomalies.map(a => [a.anomaly_id, a.simulation_run_id, a.asset_id, a.phase_id, a.category, a.anomaly_type, a.severity, a.start_step,
        a.end_step, a.detected_step, a.onset_utc, a.detected_utc, a.end_utc, a.confidence, json(a)]));
  }
  await client.query("UPDATE simulation_runs SET detection_evaluation = $2 WHERE simulation_run_id = $1",
    [result.simulation_run_id, json(result.detection_evaluation ?? null)]);
}

export async function getAnomalies(pool: pg.Pool, runId: string) {
  const { rows } = await pool.query("SELECT record FROM anomalies WHERE simulation_run_id = $1 ORDER BY start_step, category", [runId]);
  return rows.map(r => r.record);
}

export async function getAcknowledgements(pool: pg.Pool, runId: string) {
  const { rows } = await pool.query(
    `SELECT k.anomaly_id, k.acknowledged_by, k.note, k.acknowledged_at FROM alarm_acknowledgements k
       JOIN anomalies a USING (anomaly_id) WHERE a.simulation_run_id = $1 ORDER BY k.acknowledged_at`, [runId]);
  return rows;
}

/** Returns the stored acknowledgement, or null if the alarm does not exist. An existing acknowledgement is kept. */
export async function acknowledgeAlarm(pool: pg.Pool, anomalyId: string, user: string, note: string) {
  const { rows } = await pool.query(
    `INSERT INTO alarm_acknowledgements (anomaly_id, acknowledged_by, note)
       SELECT anomaly_id, $2, $3 FROM anomalies WHERE anomaly_id = $1
     ON CONFLICT (anomaly_id) DO UPDATE SET anomaly_id = EXCLUDED.anomaly_id
     RETURNING anomaly_id, acknowledged_by, note, acknowledged_at`, [anomalyId, user, note]);
  return rows[0] ?? null;
}

export async function getObservations(pool: pg.Pool, runId: string, filter: { asset_code?: string; metric_code?: string; step?: number }) {
  const { rows } = await pool.query(
    `SELECT o.observation_id, o.sensor_id, o.asset_id, a.asset_code, o.simulation_run_id, o.step_index, o.timestamp_utc, o.metric_code,
            o.observed_value, o.unit, o.quality_flag, o.provenance
       FROM sensor_observations o JOIN registry_assets a USING (asset_id)
      WHERE o.simulation_run_id = $1 AND ($2::text IS NULL OR a.asset_code = $2) AND ($3::text IS NULL OR o.metric_code = $3)
        AND ($4::int IS NULL OR o.step_index = $4)
      ORDER BY a.asset_code, o.metric_code, o.step_index`, [runId, filter.asset_code ?? null, filter.metric_code ?? null, filter.step ?? null]);
  return rows.map(r => ({ ...r, timestamp_utc: (r.timestamp_utc as Date).toISOString().replace('.000Z', 'Z') }));
}

export async function getRunComparisons(pool: pg.Pool, runId: string) {
  const { rows } = await pool.query(
    `SELECT c.comparison_id, c.identical_inputs, c.request,
            json_agg(json_build_object('dispatch_mode', cr2.dispatch_mode, 'simulation_run_id', r.simulation_run_id, 'kpis', r.kpis)
                     ORDER BY cr2.dispatch_mode) AS runs
       FROM comparison_runs cr JOIN comparisons c USING (comparison_id)
       JOIN comparison_runs cr2 ON cr2.comparison_id = c.comparison_id JOIN simulation_runs r ON r.simulation_run_id = cr2.simulation_run_id
      WHERE cr.simulation_run_id = $1 GROUP BY c.comparison_id ORDER BY c.created_at DESC`, [runId]);
  return rows;
}

/** Delete one run and its cascaded records. Refused while a saved comparison references it. */
export async function deleteRun(pool: pg.Pool, runId: string): Promise<"deleted" | "missing" | "in_comparison"> {
  const used = await pool.query("SELECT 1 FROM comparison_runs WHERE simulation_run_id = $1 LIMIT 1", [runId]);
  if (used.rowCount) return "in_comparison";
  return ((await pool.query("DELETE FROM simulation_runs WHERE simulation_run_id = $1", [runId])).rowCount ?? 0) ? "deleted" : "missing";
}

export async function markPublished(pool: pg.Pool, runId: string) {
  await pool.query("UPDATE simulation_runs SET event_published_at = now() WHERE simulation_run_id = $1", [runId]);
}

const RUN_COLUMNS = `simulation_run_id, scenario_id, scenario_name, dispatch_mode, manual_pump_fraction, start_utc, end_utc,
  duration_hours, status, provenance, engine_version, dataset_version, created_at, event_published_at, case_id, project_id, version_id`;

export async function listRuns(pool: pg.Pool, filter: { scenario_id?: string; dispatch_mode?: string; limit: number; project_id?: string; version_id?: string }) {
  const { rows } = await pool.query(
    `SELECT ${RUN_COLUMNS}, kpis,
            COALESCE((request->>'ac_load_flow')::boolean, false) AS ac_load_flow,
            COALESCE((request->>'hydraulic_network')::boolean, false) AS hydraulic_network,
            COALESCE(jsonb_array_length(request->'extra_events'), 0) AS custom_events
       FROM simulation_runs
      WHERE ($1::text IS NULL OR scenario_id = $1) AND ($2::text IS NULL OR dispatch_mode = $2)
        AND project_id = COALESCE($4::uuid, '6f1c9d2e-0001-5000-8000-000000000001') AND ($5::uuid IS NULL OR version_id = $5)
      ORDER BY created_at DESC LIMIT $3`, [filter.scenario_id ?? null, filter.dispatch_mode ?? null, filter.limit, filter.project_id ?? null, filter.version_id ?? null]);
  return rows;
}

export async function getRun(pool: pg.Pool, runId: string) {
  const { rows } = await pool.query(
    `SELECT ${RUN_COLUMNS}, code_sha256, input_hashes, forcing_ref, solvers, request, initial_state, final_state, summary, kpis, detection_evaluation,
            validation, limitations FROM simulation_runs WHERE simulation_run_id = $1`, [runId]);
  return rows[0] ?? null;
}

export async function getSteps(pool: pg.Pool, runId: string, from = 0, to = 71) {
  const { rows } = await pool.query(
    "SELECT record FROM simulation_steps WHERE simulation_run_id = $1 AND step_index BETWEEN $2 AND $3 ORDER BY step_index",
    [runId, from, to]);
  return rows.map(r => r.record);
}

/** Compact system state at the end of a step (boundary state) for dashboards and AI evidence tools. */
export async function getState(pool: pg.Pool, runId: string, step?: number) {
  const { rows } = step === undefined
    ? await pool.query("SELECT record FROM simulation_steps WHERE simulation_run_id = $1 ORDER BY step_index DESC LIMIT 1", [runId])
    : await pool.query("SELECT record FROM simulation_steps WHERE simulation_run_id = $1 AND step_index = $2", [runId, step]);
  const s = rows[0]?.record;
  if (!s) return null;
  return {
    simulation_run_id: runId, step_index: s.step_index, timestamp_utc: s.interval_end_utc, state_basis: "end_of_interval",
    reservoirs: {
      upper: { storage_m3: s.upper_storage_end_m3, level_m: s.upper_level_end_m, recycled_m3: s.upper_recycled_end_m3 },
      lower: { storage_m3: s.lower_storage_end_m3, level_m: s.lower_level_end_m },
    },
    transit_m3: { to_upper: s.transit_to_upper_end_m3, to_lower: s.transit_to_lower_end_m3 },
    hydro: { status: s.hydro_unit_status, power_w: s.hydro_power_w, flow_m3_s: s.hydro_flow_m3_s, net_head_m: s.hydro_net_head_m },
    pumps: { status: s.pump_unit_status, power_w: s.pump_power_w, flow_m3_s: s.pump_flow_m3_s, head_m: s.pump_head_m },
    solar: { ac_w: s.solar_ac_w, clipped_w: s.solar_clipped_w },
    grid: { import_w: s.import_w, export_w: s.export_w, losses_w: s.losses_w, unserved_w: s.load_unserved_w,
      main_transformer_loading_fraction: s.main_transformer_loading_fraction,
      distribution_transformer_loading_fraction: s.distribution_transformer_loading_fraction },
    water: { supply: s.supply, wastewater: s.wastewater, service_tanks: s.service_storage ?? null }, // DR-002 (null before it)
    active_events: s.active_events, reasons: s.reasons, flags: s.flags,
    units: { storage: "m3", level: "m (HG001-VD-01 synthetic datum)", power: "W", flow: "m3/s" },
  };
}

export async function getMetrics(pool: pg.Pool, runId: string, filter: { asset_id?: string; metric_code?: string }) {
  const { rows } = await pool.query(
    `SELECT asset_id, step_index, timestamp_utc, metric_code, value, unit, quality_flag, provenance FROM metric_records
      WHERE simulation_run_id = $1 AND ($2::uuid IS NULL OR asset_id = $2) AND ($3::text IS NULL OR metric_code = $3)
      ORDER BY asset_id, metric_code, step_index`, [runId, filter.asset_id ?? null, filter.metric_code ?? null]);
  return rows;
}

export async function countRuns(pool: pg.Pool): Promise<number> {
  const { rows } = await pool.query<{ n: string }>("SELECT count(*) AS n FROM simulation_runs");
  return Number(rows[0].n);
}
