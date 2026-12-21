import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { z, ZodError } from "zod";
import { v1 } from "@hydrogrid/contracts";
import { UpstreamError } from "./clients/intelligence.js";
import { ConflictError, assetDetail, assetsGeoJson, syncRegistry } from "./repositories/registry.js";
import { getMetrics, getRun, getState, getSteps, listRuns } from "./repositories/runs.js";
import { getComparison, identicalInputs, persistComparison } from "./repositories/comparisons.js";
import { publishRun, runAndPersist, type Deps } from "./services/simulation.js";

class NotFound extends Error {}
const uuid = z.string().uuid();
const route = (handler: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => handler(req, res).catch(next);
const found = <T>(value: T | null, what: string): T => { if (value === null) throw new NotFound(`${what} not found`); return value; };

export function createApp(deps: Deps) {
  const { pool, intelligence } = deps;
  const app = express();
  app.use(cors({ origin: ["http://localhost:5173", "http://127.0.0.1:5173"] }));
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => res.json({ status: "ok", service: "api", mode: "synthetic" }));
  app.get("/api/ready", route(async (_req, res) => {
    const [db, migrations, registry, engine] = await Promise.all([
      pool.query("SELECT 1").then(() => true, () => false),
      pool.query<{ v: number }>("SELECT max(version) AS v FROM schema_migrations").then(r => r.rows[0].v, () => null),
      pool.query<{ n: string }>("SELECT count(*) AS n FROM registry_assets").then(r => Number(r.rows[0].n), () => 0),
      intelligence.health(),
    ]);
    const ready = db && migrations !== null && registry > 0 && engine;
    res.status(ready ? 200 : 503).json({ ready, database: db, schema_version: migrations, registry_assets: registry, intelligence: engine });
  }));
  app.get("/api/phases", (_req, res) => res.json(["watershed", "energy", "grid", "water"].map(name => ({
    name, status: "engine_available", note: "M2 integrated simulation; inspection/anomaly modules planned (M6)",
  }))));

  // Registry (PostGIS; authoritative EPSG:32643, exchange EPSG:4326)
  app.post("/api/registry/sync", route(async (_req, res) => res.json(await syncRegistry(pool, await intelligence.registry()))));
  app.get("/api/assets", route(async (req, res) => {
    const phase = req.query.phase === undefined ? undefined : z.coerce.number().int().min(1).max(4).parse(req.query.phase);
    res.json(await assetsGeoJson(pool, phase));
  }));
  app.get("/api/assets/:assetId", route(async (req, res) => res.json(found(await assetDetail(pool, uuid.parse(req.params.assetId)), "Asset"))));

  // Scenarios and runs
  app.get("/api/scenarios", route(async (_req, res) => res.json(await intelligence.scenarios())));
  app.post("/api/runs", route(async (req, res) => {
    const { result, created, event_published } = await runAndPersist(deps, v1.runRequest.parse(req.body));
    res.status(created ? 201 : 200).json({ created, event_published, run: found(await getRun(pool, result.simulation_run_id), "Run") });
  }));
  app.get("/api/runs", route(async (req, res) => {
    const q = z.object({ scenario_id: v1.scenarioId.optional(), dispatch_mode: v1.mode.optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    res.json(await listRuns(pool, q));
  }));
  app.get("/api/runs/:runId", route(async (req, res) => res.json(found(await getRun(pool, uuid.parse(req.params.runId)), "Run"))));
  app.get("/api/runs/:runId/steps", route(async (req, res) => {
    const id = uuid.parse(req.params.runId);
    const q = z.object({ from: z.coerce.number().int().min(0).default(0), to: z.coerce.number().int().min(0).max(71).default(71) }).parse(req.query);
    found(await getRun(pool, id), "Run");
    res.json(await getSteps(pool, id, q.from, q.to));
  }));
  app.get("/api/runs/:runId/state", route(async (req, res) => {
    const step = req.query.step === undefined ? undefined : z.coerce.number().int().min(0).max(71).parse(req.query.step);
    res.json(found(await getState(pool, uuid.parse(req.params.runId), step), "Run state"));
  }));
  app.get("/api/runs/:runId/metrics", route(async (req, res) => {
    const id = uuid.parse(req.params.runId);
    const q = z.object({ asset_id: uuid.optional(), metric_code: z.string().min(1).optional() }).parse(req.query);
    found(await getRun(pool, id), "Run");
    res.json(await getMetrics(pool, id, q));
  }));
  app.post("/api/runs/:runId/publish", route(async (req, res) => {
    const run = found(await getRun(pool, uuid.parse(req.params.runId)), "Run");
    const published = await publishRun(deps, { ...run, start_utc: run.start_utc.toISOString(), end_utc: run.end_utc.toISOString() });
    res.status(published ? 200 : 503).json({ event_published: published });
  }));

  // Mode comparison on identical inputs (export vs recirculation)
  app.post("/api/comparisons", route(async (req, res) => {
    const request = v1.comparisonRequest.parse(req.body);
    const outcomes = [];
    for (const mode of request.modes) {
      outcomes.push(await runAndPersist(deps, {
        schema_version: "1.0.0", scenario_id: request.scenario_id, dispatch_mode: mode, duration_hours: request.duration_hours,
        start_utc: request.start_utc, ...(mode === "manual" ? { manual_pump_fraction: request.manual_pump_fraction } : {}),
      }));
    }
    const identical = identicalInputs(outcomes.map(o => o.result));
    const comparisonId = await persistComparison(pool, request,
      outcomes.map(o => ({ mode: o.result.dispatch_mode, runId: o.result.simulation_run_id })), identical);
    res.status(201).json(await getComparison(pool, comparisonId));
  }));
  app.get("/api/comparisons/:comparisonId", route(async (req, res) =>
    res.json(found(await getComparison(pool, uuid.parse(req.params.comparisonId)), "Comparison"))));

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof ZodError) return res.status(400).json({ error: "invalid_request", issues: error.issues });
    if (error instanceof NotFound) return res.status(404).json({ error: "not_found", message: error.message });
    if (error instanceof ConflictError) return res.status(409).json({ error: "conflict", message: error.message });
    if (error instanceof UpstreamError) {
      if (error.status === 422) return res.status(422).json({ error: "simulation_rejected_request", detail: error.detail });
      if (error.status === 500) return res.status(502).json({ error: "simulation_failed_validation", detail: error.detail });
      if (error.status === -1) return res.status(502).json({ error: "intelligence_contract_violation", detail: error.detail });
      return res.status(503).json({ error: "intelligence_unavailable", detail: error.detail });
    }
    deps.log.error({ err: error }, "unhandled API error");
    return res.status(500).json({ error: "internal_error" });
  });
  return app;
}
