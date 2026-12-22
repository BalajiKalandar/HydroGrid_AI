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
import { minioStore } from "../src/storage.js";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";

// Every migration file in apps/api/migrations, in order (the count grows with each milestone).
const MIGRATIONS = readdirSync(new URL("../migrations/", import.meta.url)).filter(f => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).map(f => Number(f.slice(0, 4))).sort((a, b) => a - b);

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
  assert.deepEqual((await migrate(pool)).applied, MIGRATIONS);
  assert.deepEqual((await migrate(pool)).applied, []);
  // 0003: pgvector is installed alongside PostGIS and usable (distance operator and HNSW index).
  const ext = (await pool.query("SELECT extname FROM pg_extension WHERE extname IN ('postgis', 'vector') ORDER BY 1")).rows.map(r => r.extname);
  assert.deepEqual(ext, ["postgis", "vector"]);
  assert.equal(Number((await pool.query("SELECT '[1,0]'::vector <=> '[0,1]'::vector AS d")).rows[0].d), 1);
  await pool.query("CREATE TEMP TABLE vec_probe (e vector(2)); CREATE INDEX ON vec_probe USING hnsw (e vector_cosine_ops)");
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
  assert.equal(await count("sensor_observations"), 60 * 24, "monitoring stored with the run");
  assert.equal(await count("anomalies"), 0, "no false alarms on a fault-free run");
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

test("version report: JSON, CSV with one row per run, printable HTML; unknown version is 404", async () => {
  const builtin = "6f1c9d2e-0001-5000-8000-0000000000a1";
  const json = await http("GET", `/api/versions/${builtin}/report`);
  assert.equal(json.status, 200);
  assert.equal(json.body.project.project_code, "HG-001");
  assert.ok(json.body.runs.some((r: any) => r.simulation_run_id === runId && r.conservation_passed === true));
  assert.match(json.body.statement, /simulated/);
  const csv = await fetch(`${base}/api/versions/${builtin}/report?format=csv`);
  assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
  assert.match(csv.headers.get("content-disposition") ?? "", /attachment; filename="HG-001-v1-report\.csv"/);
  const lines = (await csv.text()).trim().split("\r\n");
  assert.ok(lines[0].startsWith('"project_code","version_number"'));
  assert.equal(lines.length, 1 + json.body.runs.length);
  const html = await fetch(`${base}/api/versions/${builtin}/report?format=html`);
  assert.match(html.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.match(await html.text(), /<h1>HG-001/);
  assert.equal((await http("GET", "/api/versions/00000000-0000-4000-8000-000000000000/report")).status, 404);
  assert.equal((await http("GET", `/api/versions/${builtin}/report?format=pdf`)).status, 400);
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
    assert.equal(await count("schema_migrations"), MIGRATIONS.length, "schema untouched");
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

test("leak run stores detector anomalies, observations and evaluation; pre-M6 runs are backfilled", async () => {
  const request = runRequest("SCN-009", "water_priority", JAN, 24);
  const result = await intelligence.run(request as any);
  const { observations, anomalies, detection_evaluation, ...bare } = result;  // simulate a run persisted before M6
  await persistRun(pool, bare as any);
  assert.equal(Number((await pool.query("SELECT count(*) AS n FROM sensor_observations WHERE simulation_run_id = $1", [result.simulation_run_id])).rows[0].n), 0);
  const again = await http("POST", "/api/runs", request);
  assert.equal(again.body.created, false);
  const id = result.simulation_run_id;
  const found = await http("GET", `/api/runs/${id}/anomalies`);
  assert.deepEqual(found.body.map((a: any) => [a.category, a.asset_code]), [["leak", "HG001-P4-MZN001"]], "backfilled on replay");
  const flow = await http("GET", `/api/runs/${id}/observations?asset_code=HG001-P4-MZN001&metric_code=flow`);
  assert.equal(flow.body.length, 24);
  assert.ok(flow.body[20].observed_value > flow.body[5].observed_value * 1.5, "leak visible in district inflow");
  const missing = await http("GET", `/api/runs/${id}/observations?asset_code=HG001-P3-GRD001&metric_code=voltage`);
  assert.ok(missing.body.every((o: any) => o.observed_value === null && o.quality_flag === "missing"), "unsimulated channels are null, not zero");
  const run = await http("GET", `/api/runs/${id}`);
  assert.equal(run.body.detection_evaluation.recall, 1);
  assert.equal(run.body.detection_evaluation.labels_hidden_from_detectors, true);
  assert.equal((await http("GET", "/api/registry/graph")).body.connections.length, 124);
});

test("inspection imagery: checksum-verified upload to object storage, metadata in PostgreSQL, idempotent", async () => {
  assert.equal((await http("POST", "/api/inspection/sync")).status, 503, "no object store configured");
  const store = minioStore({ endPoint: process.env.MINIO_ENDPOINT ?? "minio", port: Number(process.env.MINIO_PORT ?? 9000),
    accessKey: process.env.MINIO_ROOT_USER!, secretKey: process.env.MINIO_ROOT_PASSWORD!, bucket: "hydrogrid-inspection-test" });
  const withStore = createApp({ ...deps, objects: store }).listen(0);
  await new Promise(resolve => withStore.once("listening", resolve));
  const url = `http://127.0.0.1:${(withStore.address() as AddressInfo).port}`;
  try {
    const sync = await (await fetch(`${url}/api/inspection/sync`, { method: "POST" })).json() as any;
    assert.deepEqual([sync.images, sync.inserted], [16, 16]);
    assert.equal(((await (await fetch(`${url}/api/inspection/sync`, { method: "POST" })).json()) as any).inserted, 0, "idempotent");
    const images = await (await fetch(`${url}/api/inspection/images?phase=4`)).json() as any[];
    assert.equal(images.length, 4);
    const bytes = Buffer.from(await (await fetch(`${url}${images[0].content_url}`)).arrayBuffer());
    assert.equal(createHash("sha256").update(bytes).digest("hex"), images[0].checksum_sha256);
    const evaluation = await (await fetch(`${url}/api/inspection/evaluation`)).json() as any;
    assert.equal(evaluation.images, 16);
    assert.match(evaluation.note, /not an accuracy claim/);
  } finally {
    withStore.close();
    await store.removeAll("images/");
  }
});

test("assistant route validates, persists and lists assessments; malformed output is rejected", async () => {
  const runId = (await http("GET", "/api/runs?scenario_id=SCN-009")).body[0].simulation_run_id;
  const evidenceId = "11111111-1111-5111-8111-111111111111";
  const valid = { assessment_id: "22222222-2222-5222-8222-222222222222", simulation_run_id: runId, question: "Is there a leak?", step_index: 20,
    intents: ["leak"], affected_asset_ids: [], summary: "stub", findings: [{ finding_id: "33333333-3333-5333-8333-333333333333", statement: "stub",
    status: "confirmed", evidence_refs: [evidenceId] }], evidence_refs: [{ evidence_id: evidenceId, tool: "get_active_anomalies", args: {},
    retrieved_at_utc: "2025-01-01T00:00:00Z", summary: "stub" }], probable_causes: [], cross_phase_impacts: [], recommended_actions: [],
    constraint_status: {}, confidence_level: "medium", limitations: ["stub"], generated_by: "stub", llm_used: false, provenance: "calculated",
    schema_version: "1.0.0", created_at_utc: "2025-01-01T00:00:00Z" };
  let reply: unknown = valid;
  const stubbed = createApp({ ...deps, intelligence: { ...intelligence, assess: async () => {
    const { aiAssessment } = (await import("@hydrogrid/contracts")).v1;
    const parsed = aiAssessment.safeParse(reply);
    if (!parsed.success) { const { UpstreamError } = await import("../src/clients/intelligence.js"); throw new UpstreamError(-1, parsed.error.issues); }
    return parsed.data; } } }).listen(0);
  await new Promise(resolve => stubbed.once("listening", resolve));
  const url = `http://127.0.0.1:${(stubbed.address() as AddressInfo).port}`;
  const post = async (body: unknown) => fetch(`${url}/api/assistant`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ question: "Is there a leak?", simulation_run_id: runId, step_index: 20 })).status, 200);
    assert.equal(((await (await fetch(`${url}/api/runs/${runId}/assessments`)).json()) as any[]).length, 1);
    reply = { ...valid, findings: [{ ...valid.findings[0], evidence_refs: ["44444444-4444-5444-8444-444444444444"] }] };  // uncited finding
    assert.equal((await post({ question: "Is there a leak?", simulation_run_id: runId })).status, 502);
    assert.equal((await post({ question: "", simulation_run_id: runId })).status, 400);
    assert.equal((await post({ question: "x", simulation_run_id: "00000000-0000-4000-8000-000000000000" })).status, 404);
  } finally {
    stubbed.close();
  }
});

test("forecast route is causal, advisory and persists nothing", async () => {
  const { v1 } = await import("@hydrogrid/contracts");
  const created = await http("POST", "/api/runs", runRequest("SCN-001", "hybrid", JAN, 48));
  assert.ok([200, 201].includes(created.status), "run created or replayed idempotently");
  const runId = created.body.run.simulation_run_id;
  await Promise.all(pending);
  const before = { runs: await count("simulation_runs"), steps: await count("simulation_steps"), events: received.length };
  const response = await http("POST", `/api/runs/${runId}/forecast`, { as_of_step: 23 });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const result = v1.forecastResult.parse(response.body);
  assert.equal(result.recommendation.executable, false);
  assert.equal(result.recommendation.requires_human_approval, true);
  assert.equal(result.issued_at_utc, "2025-01-16T00:00:00Z");
  // Causality: identical to a forecast built from history steps 0..23 only, though steps 24..47 are persisted.
  const history = (await http("GET", `/api/runs/${runId}/steps?from=0&to=23`)).body;
  const { projectForecastHistory } = await import("../src/services/forecast.js");
  const direct = await intelligence.forecast(v1.forecastInput.parse({ schema_version: "1.0.0", simulation_run_id: runId,
    scenario_id: "SCN-001", as_of_step: 23, dispatch_mode: "hybrid", objective: "balanced", manual_pump_fraction: null,
    history: projectForecastHistory(history) }));
  assert.deepEqual(result, direct);
  await new Promise(resolve => setTimeout(resolve, 300));
  await Promise.all(pending);
  assert.deepEqual({ runs: await count("simulation_runs"), steps: await count("simulation_steps"), events: received.length }, before);
  // Rejections: beyond the run, before 24 h of history, manual without a fraction, unknown run.
  const short = (await http("POST", "/api/runs", runRequest("SCN-001", "hybrid", APR, 24))).body.run.simulation_run_id;
  assert.equal((await http("POST", `/api/runs/${short}/forecast`, { as_of_step: 30 })).status, 422);
  assert.equal((await http("POST", `/api/runs/${runId}/forecast`, { as_of_step: 22 })).status, 400);
  assert.equal((await http("POST", `/api/runs/${runId}/forecast`, { as_of_step: 23, dispatch_mode: "manual" })).status, 400);
  assert.equal((await http("POST", "/api/runs/00000000-0000-4000-8000-000000000000/forecast", { as_of_step: 23 })).status, 404);
});

test("opt-in AC load flow persists verification results without changing the dispatch", async () => {
  const off = await intelligence.run(runRequest("SCN-008", "hybrid", APR, 6) as any);
  const created = await http("POST", "/api/runs", runRequest("SCN-008", "hybrid", APR, 6, { ac_load_flow: true }));
  assert.ok([200, 201].includes(created.status));
  const id = created.body.run.simulation_run_id;
  assert.notEqual(id, off.simulation_run_id, "AC request has its own run identity");
  const run = await http("GET", `/api/runs/${id}`);
  assert.equal(run.body.request.ac_load_flow, true);
  assert.equal(run.body.solvers.electrical, "simplified_active_power_balance_fallback");
  assert.match(run.body.solvers.electrical_ac_verification, /^pandapower_newton_raphson_ac_verification/);
  const ac = run.body.summary.electrical_ac;
  assert.equal(ac.steps_solved, 6);
  assert.ok(ac.max_abs_residual_active_w <= 1);
  assert.equal(ac.network_status, "provisional_screening_parameters_not_approved");
  const steps = await http("GET", `/api/runs/${id}/steps`);
  assert.equal(steps.body.length, 6);
  steps.body.forEach((s: any, i: number) => {
    assert.equal(s.ac.status, "solved");
    assert.deepEqual(s.ac.transformers_out_of_service, ["TRF003"]);
    assert.equal(s.import_w, off.steps[i].import_w, "dispatch ledger unchanged by AC verification");
    assert.equal(s.export_w, off.steps[i].export_w);
  });
  assert.equal((await http("POST", "/api/runs", runRequest("SCN-001", "hybrid", APR, 2, { ac_load_flow: "yes" }))).status, 400);
});

test("opt-in hydraulic network persists verification results without changing the supply", async () => {
  const off = await intelligence.run(runRequest("SCN-009", "hybrid", APR, 14) as any);
  const created = await http("POST", "/api/runs", runRequest("SCN-009", "hybrid", APR, 14, { hydraulic_network: true }));
  assert.ok([200, 201].includes(created.status));
  const id = created.body.run.simulation_run_id;
  assert.notEqual(id, off.simulation_run_id, "hydraulic request has its own run identity");
  const run = await http("GET", `/api/runs/${id}`);
  assert.equal(run.body.request.hydraulic_network, true);
  assert.equal(run.body.solvers.water_network, "simplified_mass_balance_fallback");
  assert.match(run.body.solvers.water_network_hydraulic_verification, /^wntr_steady_state_hydraulic_verification/);
  const h = run.body.summary.hydraulic;
  assert.equal(h.steps_solved, 14);
  assert.ok(h.max_continuity_residual_m3_s <= 1e-6);
  // DR-001: the engine's dynamic-lift pumping is authoritative; WNTR verifies it independently.
  assert.ok(Math.abs(h.hydraulic_pumping_wh - h.engine_pumping_wh) <= 1e-4 * h.engine_pumping_wh);
  assert.equal(h.violation_counts.pumping_power_not_served, undefined);
  const steps = await http("GET", `/api/runs/${id}/steps`);
  steps.body.forEach((s: any, i: number) => {
    assert.equal(s.hydraulic.status, "solved");
    assert.deepEqual(s.supply, off.steps[i].supply, "supply ledger unchanged by hydraulic verification");
  });
  assert.ok(steps.body[13].hydraulic.service.MZN001.leak_m3_s > 0, "leak event active from hour 12");
  assert.equal((await http("POST", "/api/runs", runRequest("SCN-001", "hybrid", APR, 2, { hydraulic_network: "yes" }))).status, 400);
});

test("knowledge index: idempotent incremental re-index and labelled hybrid search with stable citations", async () => {
  const lazy = await http("GET", "/api/knowledge/search?q=grid%20outage%20water%20supply&k=3");
  assert.equal(lazy.status, 200, "first search builds the index on demand");
  const again = await http("POST", "/api/knowledge/reindex");
  assert.equal(again.status, 200);
  assert.equal(again.body.chunks_written, 0, "unchanged corpus writes nothing");
  assert.equal(again.body.added + again.body.updated, 0);
  assert.equal(again.body.unchanged, again.body.documents_current);
  assert.deepEqual(again.body.rejected, []);
  const docs = await http("GET", "/api/knowledge/documents");
  assert.ok(docs.body.length >= 25 && docs.body.every((d: any) => !d.path.includes(".env")));
  assert.ok(docs.body.some((d: any) => d.path === "docs/adr/0003-reproducible-local-setup.md" && d.status === "historical"));

  const search = await http("GET", "/api/knowledge/search?q=which%20scenario%20injects%20a%20pipeline%20leak&k=4");
  assert.equal(search.status, 200);
  assert.equal(search.body.untrusted_content, true);
  assert.ok(search.body.results.some((r: any) => r.section === "SCN-009 Pipeline leakage" && r.status === "current_approved"));
  const cite = search.body.results[0];
  const chunk = await http("GET", `/api/knowledge/chunks/${cite.chunk_id}`);
  assert.equal(chunk.status, 200);
  assert.equal(chunk.body.text, cite.text, "citation resolves to the same text");
  assert.equal(chunk.body.revision, cite.revision);

  const q = "q=30%20m%20surrogate%20provisional%20network%20findings&k=20&path_prefix=docs/BACKEND_PROGRESS.md";
  const current = await http("GET", `/api/knowledge/search?${q}`);
  assert.ok(current.body.results.every((r: any) => r.status !== "superseded"), "superseded excluded by default");
  const withOld = await http("GET", `/api/knowledge/search?${q}&include_superseded=true`);
  const old = withOld.body.results.filter((r: any) => r.status === "superseded");
  assert.ok(old.length > 0 && old.every((r: any) => r.superseded_by.endsWith("DR-001-distribution-pumping-energy.md")));

  const scenarios = await http("GET", "/api/knowledge/search?q=transformer&source_types=scenario&k=5");
  assert.ok(scenarios.body.results.length > 0 && scenarios.body.results.every((r: any) => r.source_type === "scenario"));
  assert.equal((await http("GET", "/api/knowledge/search?q=x")).status, 400);
  assert.equal((await http("GET", "/api/knowledge/search?q=pumping&statuses=approved")).status, 400);
  assert.equal((await http("GET", "/api/knowledge/chunks/00000000-0000-4000-8000-000000000000")).status, 404);
});

test("central assistant: validated answers, per-conversation bounded history of scopes, isolation fields and errors", async () => {
  const runId = (await http("GET", "/api/runs?scenario_id=SCN-009")).body[0].simulation_run_id;
  const seen: any[] = [];
  const citation = "55555555-5555-4555-8555-555555555555";
  const make = (req: any, extra: any = {}) => ({
    schema_version: "1.0.0", answer_id: crypto.randomUUID(), conversation_id: req.conversation_id, turn_index: req.turn_index,
    question: req.question, created_at_utc: "2025-01-01T00:00:00Z",
    scope: { simulation_run_id: req.context.simulation_run_id ?? null, step_index: null, asset_code: req.context.asset_code ?? null, phase: null,
      as_of_step: null, scenario_id: null, inherited: [], history_turns_used: 0, history_turns_isolated: 0 },
    intents: ["knowledge"], route: "knowledge", answer: "stub", answer_statement_refs: ["S1"],
    statements: [{ statement_id: crypto.randomUUID(), ref: "S1", kind: "approved_knowledge", text: "stub", evidence_refs: [], citation_refs: [citation],
      knowledge_status: "current_approved", requires_human_approval: false }],
    evidence: [], citations: [{ chunk_id: citation, path: "docs/closed-loop.md", title: "t", section: "s", status: "current_approved", superseded_by: null,
      revision: "abc", source_type: "safety_constraints", excerpt: "x", vector_similarity: 0.8, quoted: true }],
    missing_evidence: [], limitations: ["stub"], approval_required: false, actuation: "none", llm_used: false,
    generated_by: "central_deterministic_v1", provenance: "calculated",
    metrics: { latency_ms: 5, llm_calls: 0, input_tokens: null, output_tokens: null, tool_calls: 0, knowledge_queries: 1 }, ...extra });
  let mutate = (a: any) => a;
  const stubbed = createApp({ ...deps, intelligence: { ...intelligence, ask: async (req: any) => {
    seen.push(req);
    const { centralAnswer } = (await import("@hydrogrid/contracts")).v1;
    const parsed = centralAnswer.safeParse(mutate(make(req)));
    if (!parsed.success) { const { UpstreamError } = await import("../src/clients/intelligence.js"); throw new UpstreamError(-1, parsed.error.issues); }
    return parsed.data; } } }).listen(0);
  await new Promise(resolve => stubbed.once("listening", resolve));
  const url = `http://127.0.0.1:${(stubbed.address() as AddressInfo).port}`;
  const ask = async (body: unknown) => {
    const r = await fetch(`${url}/api/assistant/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() as any };
  };
  try {
    const first = await ask({ question: "What must happen before any recommendation is applied?" });
    assert.equal(first.status, 200);
    const conversation = first.body.conversation_id;
    assert.equal(first.body.turn_index, 0);
    assert.deepEqual(seen[0].history, [], "new conversation has no history");
    for (let i = 1; i <= 7; i++) {
      const r = await ask({ question: `follow-up ${i}`, conversation_id: conversation,
        context: { simulation_run_id: runId, asset_code: "HG001-P4-MZN001" } });
      assert.equal(r.status, 200);
      assert.equal(r.body.turn_index, i);
    }
    const last = seen.at(-1);
    assert.equal(last.history.length, 6, "history bounded to six turns");
    assert.deepEqual(Object.keys(last.history[0]).sort(), ["intents", "question", "scope"], "scopes only; prior answers never re-sent");
    assert.equal(last.history.at(-1).scope.simulation_run_id, runId);
    const stored = await fetch(`${url}/api/assistant/conversations/${conversation}`);
    const turns = ((await stored.json()) as any).turns;
    assert.equal(turns.length, 8);
    assert.ok(turns.every((t: any) => t.actuation === "none"));
    // A different conversation starts clean.
    const other = await ask({ question: "Another topic", context: { simulation_run_id: runId } });
    assert.notEqual(other.body.conversation_id, conversation);
    assert.deepEqual(seen.at(-1).history, []);
    // Malformed upstream answers are rejected, not stored.
    mutate = a => ({ ...a, statements: [{ ...a.statements[0], citation_refs: ["66666666-6666-4666-8666-666666666666"] }] });
    assert.equal((await ask({ question: "q", conversation_id: conversation })).status, 502);
    mutate = a => ({ ...a, statements: [{ ...a.statements[0], kind: "recommendation" }] });  // recommendation without approval flag
    assert.equal((await ask({ question: "q", conversation_id: conversation })).status, 502);
    mutate = a => a;
    assert.equal(((await (await fetch(`${url}/api/assistant/conversations/${conversation}`)).json()) as any).turns.length, 8);
    assert.equal((await ask({ question: "" })).status, 400);
    assert.equal((await ask({ question: "q", context: { asset_code: "pump 2" } })).status, 400);
    assert.equal((await ask({ question: "q", context: { simulation_run_id: "00000000-0000-4000-8000-000000000000" } })).status, 404);
    assert.equal((await fetch(`${url}/api/assistant/conversations/00000000-0000-4000-8000-000000000000`)).status, 404);
  } finally {
    stubbed.close();
  }
});
