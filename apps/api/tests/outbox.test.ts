import { test } from "node:test";
import assert from "node:assert/strict";
import { startOutbox } from "../src/services/outbox.js";

/** In-memory stand-ins: a pool that answers the two outbox queries and a broker that can be down. */
function fakes(unpublished: string[]) {
  const published = new Set<string>(), sent: string[] = [];
  let up = false;
  const pool = {
    async query(sql: string, params: unknown[]) {
      if (sql.startsWith("UPDATE")) { published.add(params[0] as string); return { rows: [] }; }
      return { rows: unpublished.filter(id => !published.has(id)).slice(0, params[0] as number).map(id => ({
        simulation_run_id: id, scenario_id: "SCN-001", dispatch_mode: "hybrid", start_utc: "2025-01-15T00:00:00Z", end_utc: "2025-01-17T00:00:00Z", kpis: {} })) };
    },
  };
  const events = { async publish(_t: string, p: { simulation_run_id: string }) { if (!up) throw new Error("broker down"); sent.push(p.simulation_run_id); }, async close() {} };
  const log = { info() {}, warn() {} };
  return { deps: { pool, events, log } as never, published, sent, setUp: (v: boolean) => { up = v; } };
}

test("outbox republishes unpublished runs oldest first once the broker is back", async () => {
  const f = fakes(["a", "b", "c"]);
  const box = startOutbox(f.deps, { intervalMs: 0, batch: 2 });
  await assert.rejects(box.tick(), /publication failed/);
  assert.equal(f.published.size, 0);
  f.setUp(true);
  assert.equal(await box.tick(), 2);
  assert.equal(await box.tick(), 1);
  assert.equal(await box.tick(), 0);
  assert.deepEqual(f.sent, ["a", "b", "c"]);
  await box.stop();
});

test("failed passes back off exponentially up to the cap and reset after success", async () => {
  const f = fakes(["a"]);
  const box = startOutbox(f.deps, { intervalMs: 5, maxMs: 20 });
  await new Promise(r => setTimeout(r, 120));
  assert.equal(box.delayMs, 20);
  f.setUp(true);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(box.delayMs, 5);
  assert.deepEqual(f.sent, ["a"]);
  await box.stop();
});
