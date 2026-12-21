/**
 * M3 integration tests against the real Compose services (PostGIS, intelligence engine, Mosquitto).
 * Uses a throwaway database `hydrogrid_m3_test` on the same server; the development database is untouched.
 * Run inside the api container: `docker compose run --rm api pnpm test`.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import pg from "pg";
import pino from "pino";
import mqtt from "mqtt";
import { createApp } from "../src/app.js";
import { intelligenceClient } from "../src/clients/intelligence.js";
import { loadConfig } from "../src/config.js";
import { migrate } from "../src/db/migrate.js";
import { mqttPublisher, type EventPublisher } from "../src/events.js";
import { persistRun } from "../src/repositories/runs.js";
import type { Deps } from "../src/services/simulation.js";
import { uuidv5 } from "../src/lib/ids.js";
import { DEMO_COMPARISONS, RESET_PHRASE } from "../src/services/demo.js";

const config = loadConfig();
const TEST_DB = "hydrogrid_m3_test";
const adminUrl = new URL(config.DATABASE_URL);
const testUrl = new URL(config.DATABASE_URL);
testUrl.pathname = `/${TEST_DB}`;
const admin = new pg.Pool({ connectionString: adminUrl.toString(), max: 1 });
let pool: pg.Pool;
let server: Server;
let base: string;
let deps: Deps;
let subscriber: mqtt.MqttClient;
const received: { topic: string; payload: any; persistedAtReceipt: boolean }[] = [];
const pending: Promise<void>[] = [];
const resetEvents: { payload: any; runsAtReceipt: number }[] = [];
const intelligence = intelligenceClient(config.INTELLIGENCE_URL, 120_000);
const JAN = "2025-01-15T00:00:00Z";
const APR = "2025-04-17T00:00:00Z";
const runRequest = (scenario_id: string, dispatch_mode: string, start_utc: string, duration_hours = 24, extra = {}) =>
  ({ schema_version: "1.0.0", scenario_id, dispatch_mode, duration_hours, start_utc, ...extra });

async function http(method: string, path: string, body?: unknown) {
  const response = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() as any };
}
const count = async (table: string) => Number((await pool.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);

before(async () => {
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  pool = new pg.Pool({ connectionString: testUrl.toString(), max: 5 });
  // Reproduce the pre-M3 init-only table so the migration's legacy handling is exercised.
  await pool.query("CREATE EXTENSION IF NOT EXISTS postgis");
  await pool.query("CREATE TABLE assets (id text PRIMARY KEY, kind text NOT NULL, name text NOT NULL, geom geometry(Geometry,4326), provenance text NOT NULL)");
  subscriber = await mqtt.connectAsync(config.MQTT_URL);
  await subscriber.subscribeAsync(["hydrogrid/HG-001/simulation/runs/+", "hydrogrid/HG-001/demo/reset"], { qos: 1 });
  subscriber.on("message", (topic, message) => {
    const payload = JSON.parse(message.toString());
    if (topic.endsWith("/demo/reset")) {
      pending.push(pool.query("SELECT count(*) AS n FROM simulation_runs").then(r => { resetEvents.push({ payload, runsAtReceipt: Number(r.rows[0].n) }); }));
      return;
    }
    pending.push(pool.query("SELECT 1 FROM simulation_runs WHERE simulation_run_id = $1", [payload.simulation_run_id])
      .then(r => { received.push({ topic, payload, persistedAtReceipt: r.rowCount === 1 }); }));
  });
});

after(async () => {
  server?.close();
  await subscriber?.endAsync();
  await deps?.events.close();
  await pool?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.end();
});

test("migrations apply once, keep the legacy table, and refuse drift", async () => {
  assert.deepEqual((await migrate(pool)).applied, [1]);
  assert.deepEqual((await migrate(pool)).applied, []);
  assert.equal(await count("legacy_assets_v0"), 0);
  const original = (await pool.query("SELECT checksum FROM schema_migrations WHERE version = 1")).rows[0].checksum;
  await pool.query("UPDATE schema_migrations SET checksum = repeat('0', 64) WHERE version = 1");
  await assert.rejects(migrate(pool), /checksum mismatch/);
  await pool.query("UPDATE schema_migrations SET checksum = $1 WHERE version = 1", [original]);
  await pool.query("INSERT INTO schema_migrations (version, name, checksum) VALUES (99, 'ghost', repeat('1', 64))");
  await assert.rejects(migrate(pool), /not on disk/);
  await pool.query("DELETE FROM schema_migrations WHERE version = 99");
  assert.deepEqual((await migrate(pool)).applied, []);
});

test("app starts with real intelligence and MQTT", async () => {
  deps = { pool, intelligence, events: mqttPublisher(config.MQTT_URL, 3000), log: pino({ level: "silent" }) };
  server = createApp(deps).listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ready = await http("GET", "/api/ready");
  assert.equal(ready.status, 503); // registry not yet loaded
  assert.equal(ready.body.intelligence, true);
});

test("registry sync is transactional, idempotent and served as GeoJSON", async () => {
  const first = await http("POST", "/api/registry/sync");
  assert.equal(first.status, 200);
  assert.deepEqual([first.body.status, first.body.assets, first.body.connections, first.body.sensors], ["loaded", 84, 124, 60]);
  assert.equal((await http("POST", "/api/registry/sync")).body.status, "unchanged");
  assert.equal(await count("registry_assets"), 84);
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM registry_assets WHERE ST_SRID(geom) = 32643 AND ST_IsValid(geom)")).rows[0].n), 84);
  const geo = await http("GET", "/api/assets?phase=2");
  assert.equal(geo.body.features.length, 21);
  for (const f of geo.body.features) {
    const [lon, lat] = f.geometry.type === "Point" ? f.geometry.coordinates : f.geometry.coordinates[0][0];
    assert.ok(Math.abs(lon - 73.45) < 0.2 && Math.abs(lat - 18.5) < 0.2, "EPSG:4326 near the fictional anchor");
  }
  const pump = geo.body.features.find((f: any) => f.properties.asset_code === "HG001-P2-TRB001");
  const detail = await http("GET", `/api/assets/${pump.id}`);
  assert.ok(detail.body.ports.length > 0 && detail.body.connections.length > 0);
  assert.equal((await http("GET", "/api/assets/00000000-0000-0000-0000-000000000000")).status, 404);
  assert.equal((await http("GET", "/api/ready")).status, 200);
});

let runId: string;
test("runs persist atomically before the MQTT event, and replays are idempotent", async () => {
  const created = await http("POST", "/api/runs", runRequest("SCN-004", "water_priority", APR));
  assert.equal(created.status, 201);
  assert.equal(created.body.created, true);
  assert.equal(created.body.event_published, true);
  runId = created.body.run.simulation_run_id;
  assert.ok(created.body.run.event_published_at);
  assert.equal(await count("simulation_steps"), 24);
  assert.equal(await count("metric_records"), 24 * 24);
  const again = await http("POST", "/api/runs", runRequest("SCN-004", "water_priority", APR));
  assert.equal(again.status, 200);
  assert.equal(again.body.run.simulation_run_id, runId);
  assert.equal(await count("simulation_runs"), 1);
  await new Promise(resolve => setTimeout(resolve, 300));
  await Promise.all(pending);
  const event = received.find(e => e.payload.simulation_run_id === runId);
  assert.ok(event, "event received");
  assert.equal(event!.persistedAtReceipt, true, "run row committed before the event was published");
  assert.equal(event!.topic, `hydrogrid/HG-001/simulation/runs/${runId}`);
  assert.equal(received.filter(e => e.payload.simulation_run_id === runId).length, 1, "replay does not republish");
});

test("run read endpoints: detail, steps, state and metrics", async () => {
  const run = await http("GET", `/api/runs/${runId}`);
  assert.equal(run.body.status, "valid");
  assert.ok(run.body.kpis.pumped_from_lower_m3 > 0 && run.body.kpis.water_demand_fulfilment === 1);
  const steps = await http("GET", `/api/runs/${runId}/steps?from=5&to=7`);
  assert.deepEqual(steps.body.map((s: any) => s.step_index), [5, 6, 7]);
  const state = await http("GET", `/api/runs/${runId}/state?step=6`);
  assert.equal(state.body.reservoirs.upper.storage_m3, steps.body[1].upper_storage_end_m3);
  assert.equal(state.body.timestamp_utc, steps.body[1].interval_end_utc);
  assert.equal((await http("GET", `/api/runs/${runId}/state`)).body.step_index, 23);
  const storage = await http("GET", `/api/runs/${runId}/metrics?metric_code=storage_volume_end`);
  assert.equal(storage.body.length, 48);
  assert.ok(storage.body.every((m: any) => m.unit === "m3" && m.provenance === "calculated"));
  assert.equal((await http("GET", "/api/runs?scenario_id=SCN-004")).body.length, 1);
  assert.equal((await http("GET", "/api/runs/not-a-uuid")).status, 400);
});

test("invalid and rejected requests persist nothing", async () => {
  const before = await count("simulation_runs");
  assert.equal((await http("POST", "/api/runs", { ...runRequest("SCN-001", "manual", JAN) })).status, 400); // manual without fraction
  assert.equal((await http("POST", "/api/runs", runRequest("SCN-001", "hybrid", "2025-12-31T12:00:00Z", 48))).status, 422); // outside forcing year
  assert.equal((await http("POST", "/api/runs", runRequest("SCN-001", "hybrid", JAN, 100))).status, 400);
  assert.equal(await count("simulation_runs"), before);
});

test("a failed persistence rolls back the whole run", async () => {
  const result = await intelligence.run(runRequest("SCN-001", "grid_priority", JAN, 3) as any);
  result.metric_records![5] = { ...result.metric_records![5], asset_id: "00000000-0000-4000-8000-000000000000" };
  await assert.rejects(persistRun(pool, result), /foreign key/);
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM simulation_runs WHERE simulation_run_id = $1", [result.simulation_run_id])).rows[0].n), 0);
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM simulation_steps WHERE simulation_run_id = $1", [result.simulation_run_id])).rows[0].n), 0);
});

test("comparison runs share inputs and show export versus recirculation", async () => {
  const comparison = await http("POST", "/api/comparisons", {
    schema_version: "1.0.0", scenario_id: "SCN-004", start_utc: APR, duration_hours: 24, modes: ["water_priority", "grid_priority"],
  });
  assert.equal(comparison.status, 201);
  assert.equal(comparison.body.identical_inputs, true);
  const byMode = Object.fromEntries(comparison.body.runs.map((r: any) => [r.dispatch_mode, r.kpis]));
  assert.ok(byMode.water_priority.pumped_from_lower_m3 > 0 && byMode.grid_priority.pumped_from_lower_m3 === 0);
  assert.ok(byMode.grid_priority.net_export_wh > byMode.water_priority.net_export_wh);
  assert.ok(byMode.water_priority.return_pump_consumption_wh > byMode.water_priority.recoverable_from_pumped_water_wh);
  assert.equal(comparison.body.runs.find((r: any) => r.dispatch_mode === "water_priority").simulation_run_id, runId, "reuses the stored run");
  const fetched = await http("GET", `/api/comparisons/${comparison.body.comparison_id}`);
  assert.equal(fetched.body.runs.length, 2);
  assert.equal((await http("POST", "/api/comparisons", { schema_version: "1.0.0", scenario_id: "SCN-004", start_utc: APR,
    duration_hours: 24, modes: ["manual", "hybrid"] })).status, 400);
});

test("MQTT outage never loses a persisted run; publication can be retried", async () => {
  const failing: EventPublisher = { publish: async () => { throw new Error("broker down"); }, close: async () => undefined };
  const offline = createApp({ ...deps, events: failing }).listen(0);
  await new Promise(resolve => offline.once("listening", resolve));
  const url = `http://127.0.0.1:${(offline.address() as AddressInfo).port}`;
  const response = await fetch(`${url}/api/runs`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(runRequest("SCN-010", "water_priority", JAN, 24)) });
  const body = await response.json() as any;
  offline.close();
  assert.equal(response.status, 201);
  assert.equal(body.event_published, false);
  assert.equal(body.run.event_published_at, null);
  const retry = await http("POST", `/api/runs/${body.run.simulation_run_id}/publish`);
  assert.equal(retry.status, 200);
  assert.ok((await http("GET", `/api/runs/${body.run.simulation_run_id}`)).body.event_published_at);
});

test("UUIDv5 is byte-compatible with the Python registry identities", async () => {
  const { rows } = await pool.query("SELECT asset_code, asset_id FROM registry_assets ORDER BY asset_code LIMIT 5");
  for (const r of rows) assert.equal(uuidv5(`HG-001/${r.asset_code}`), r.asset_id);
});

test("comparison IDs are deterministic, keep the requested mode order and are listed", async () => {
  const request = { schema_version: "1.0.0", scenario_id: "SCN-004", start_utc: APR, duration_hours: 24, modes: ["grid_priority", "water_priority"] };
  const first = await http("POST", "/api/comparisons", request);
  const again = await http("POST", "/api/comparisons", request);
  assert.equal(first.body.comparison_id, again.body.comparison_id);
  assert.deepEqual(first.body.runs.map((r: any) => r.dispatch_mode), ["grid_priority", "water_priority"], "first mode is the baseline");
  const listed = await http("GET", "/api/comparisons?limit=10");
  assert.equal(listed.body.filter((c: any) => c.comparison_id === first.body.comparison_id).length, 1);
  assert.deepEqual(listed.body.find((c: any) => c.comparison_id === first.body.comparison_id).modes, ["grid_priority", "water_priority"]);
});

test("demo reset is opt-in, phrase-guarded, deletes only simulation data and reseeds idempotently", async () => {
  assert.equal((await http("POST", "/api/demo/reset", { confirm: RESET_PHRASE })).status, 403, "disabled by default");
  const demo = createApp(deps, { allowDemoReset: true }).listen(0);
  await new Promise(resolve => demo.once("listening", resolve));
  const url = `http://127.0.0.1:${(demo.address() as AddressInfo).port}`;
  const call = async (path: string, body?: unknown) => {
    const r = await fetch(`${url}${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() as any };
  };
  try {
    assert.equal((await call("/api/demo")).body.reset_enabled, true);
    assert.equal((await call("/api/demo/reset", { confirm: "yes" })).status, 400);
    assert.ok(await count("simulation_runs") > 0);
    const reset = await call("/api/demo/reset", { confirm: RESET_PHRASE });
    assert.equal(reset.status, 200);
    assert.ok(reset.body.deleted.simulation_runs > 0 && reset.body.event_published);
    for (const table of ["simulation_runs", "simulation_steps", "metric_records", "comparisons", "comparison_runs"]) assert.equal(await count(table), 0, table);
    assert.equal(await count("registry_assets"), 84, "registry untouched");
    assert.equal(await count("schema_migrations"), 1, "schema untouched");
    await new Promise(resolve => setTimeout(resolve, 300));
    await Promise.all(pending);
    assert.equal(resetEvents.at(-1)?.runsAtReceipt, 0, "reset event published after the delete committed");

    const seeded = await call("/api/demo/reset", { confirm: RESET_PHRASE, reseed: true });
    assert.equal(seeded.body.seeded.comparisons.length, DEMO_COMPARISONS.length);
    const runs = await count("simulation_runs");
    assert.equal(runs, 10, "7 comparison runs + leak, drought and heavy-rainfall runs");
    for (const c of seeded.body.seeded.comparisons) {
      const detail = (await call(`/api/comparisons/${c.comparison_id}`)).body;
      const signatures = detail.runs.map((r: any) => JSON.stringify(r.kpis));
      assert.equal(new Set(signatures).size, signatures.length, `${c.key}: every compared mode must produce a different result`);
    }
    const reseed = await call("/api/demo/seed", {});
    assert.deepEqual(reseed.body.comparisons.map((c: any) => c.comparison_id), seeded.body.seeded.comparisons.map((c: any) => c.comparison_id));
    assert.equal(await count("simulation_runs"), runs, "seeding twice changes nothing");
    assert.equal(await count("comparisons"), DEMO_COMPARISONS.length);
  } finally {
    demo.close();
  }
});
