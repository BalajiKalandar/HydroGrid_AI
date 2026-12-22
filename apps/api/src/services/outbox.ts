import type { Deps } from "./simulation.js";
import { publishRun } from "./simulation.js";

/**
 * Outbox retry for run events. A run is persisted before its MQTT event is published; a failed publication leaves
 * event_published_at NULL. This loop republishes those runs oldest first, stops a pass at the first failure (broker
 * down), and backs off exponentially up to maxMs. At-least-once: consumers dedupe on simulation_run_id.
 */
export function startOutbox(deps: Pick<Deps, "pool" | "events" | "log">, opts: { intervalMs: number; maxMs?: number; batch?: number }) {
  const maxMs = opts.maxMs ?? 600_000, batch = opts.batch ?? 20;
  let delay = opts.intervalMs, timer: NodeJS.Timeout | undefined, stopped = false, running: Promise<number> | undefined;

  async function tick(): Promise<number> {
    const { rows } = await deps.pool.query(
      `SELECT simulation_run_id, scenario_id, dispatch_mode, start_utc, end_utc, kpis FROM simulation_runs
        WHERE event_published_at IS NULL ORDER BY created_at LIMIT $1`, [batch]);
    let published = 0;
    for (const r of rows) {
      const ok = await publishRun(deps as Deps, { ...r, start_utc: new Date(r.start_utc).toISOString(), end_utc: new Date(r.end_utc).toISOString() });
      if (!ok) throw new Error("MQTT publication failed");
      published++;
    }
    if (published) deps.log.info({ published }, "outbox republished run events");
    return published;
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(async () => {
      running = tick();
      try { await running; delay = opts.intervalMs; } catch (error) {
        delay = Math.min(delay * 2, maxMs);
        deps.log.warn({ err: error, retry_in_ms: delay }, "outbox pass failed; backing off");
      } finally { running = undefined; schedule(); }
    }, delay);
    timer.unref();
  }
  if (opts.intervalMs > 0) schedule();
  return {
    tick,
    get delayMs() { return delay; },
    async stop() { stopped = true; clearTimeout(timer); await running?.catch(() => undefined); },
  };
}

export async function unpublishedRuns(pool: Deps["pool"]): Promise<number> {
  const { rows } = await pool.query<{ n: string }>("SELECT count(*) AS n FROM simulation_runs WHERE event_published_at IS NULL");
  return Number(rows[0].n);
}
