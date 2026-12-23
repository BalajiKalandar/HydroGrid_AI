import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import type pg from "pg";
import type { ObjectStore } from "../storage.js";
import type { Deps } from "./simulation.js";

/**
 * HydroFlow Intelligence (C7). The optional worker (compose profile "hydroflow") runs OpenFOAM and the surrogate; this
 * module owns persistence (PostgreSQL rows + MinIO artifacts) and serves the precomputed reference pack when the worker
 * is absent. Every payload keeps its provenance: cfd_solved, surrogate_predicted or reference_pack. Recommendations are
 * advisory and need a recorded human decision; nothing here actuates equipment.
 */
export class HydroflowUnavailable extends Error {}
export class HydroflowUpstream extends Error {
  constructor(public status: number, public detail: unknown) { super(`HydroFlow worker error ${status}`); }
}

const TERMINAL = new Set(["accepted", "rejected", "failed", "cancelled"]);
const caseId = z.string().regex(/^r-[0-9a-f]{12}$/);
const modelId = z.string().regex(/^gpr-[0-9a-f]{12}$/);
const studyId = z.string().regex(/^s-[0-9a-f]{12}$/);

export function hydroflowClient(baseUrl: string | undefined, timeoutMs = 20_000) {
  return async function call<T = unknown>(method: "GET" | "POST", pathname: string, body?: unknown, timeout = timeoutMs): Promise<T> {
    if (!baseUrl) throw new HydroflowUnavailable("HydroFlow worker is not configured (HYDROFLOW_URL)");
    let res: globalThis.Response;
    try {
      res = await fetch(new URL(pathname, baseUrl), { method, signal: AbortSignal.timeout(timeout),
        headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new HydroflowUnavailable("HydroFlow worker is not running. Start it with: docker compose --profile hydroflow up -d hydroflow");
    }
    const payload = await res.json().catch(() => null);
    if (!res.ok) throw new HydroflowUpstream(res.status, payload);
    return payload as T;
  };
}
export type HydroflowCall = ReturnType<typeof hydroflowClient>;

/** Precomputed CFD reference pack shipped in the repository (data/hydroflow-reference). Read-only. */
export function referencePack(dir: string) {
  const file = (rel: string) => {
    const p = path.resolve(dir, rel);
    if (!p.startsWith(path.resolve(dir) + path.sep) || !existsSync(p)) return null;
    return JSON.parse(readFileSync(p, "utf8")) as unknown;
  };
  const index = () => (file("index.json") ?? { cases: [], models: [], studies: [] }) as
    { cases: Record<string, unknown>[]; models: Record<string, unknown>[]; studies: Record<string, unknown>[]; hill_chart?: unknown; [k: string]: unknown };
  return { index, file };
}

type Row = Record<string, unknown>;
const caseRow = (r: Row) => ({ ...(r.summary as Row ?? {}), case_id: r.case_id, tag: r.tag, inputs: r.inputs, mesh_level: r.mesh_level,
  iterations: r.iterations, status: r.status, stage: r.stage, reason: r.reason, case_input_sha256: r.case_input_sha256,
  geometry_sha256: r.geometry_sha256, provenance: r.provenance, requested_by: r.requested_by, created_at: r.created_at, updated_at: r.updated_at });

async function upsertCase(pool: pg.Pool, w: Row, user: string | null) {
  const summary = Object.fromEntries(["performance", "checks", "cavitation", "gates", "mesh_quality", "wall_time_s", "iteration",
    "cancellation_requested"].filter(k => w[k] !== undefined).map(k => [k, w[k]]));
  await pool.query(`INSERT INTO hydroflow_cases (case_id, tag, inputs, mesh_level, iterations, status, stage, reason, summary,
      case_input_sha256, geometry_sha256, requested_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    ON CONFLICT (case_id) DO UPDATE SET status = EXCLUDED.status, stage = EXCLUDED.stage, reason = EXCLUDED.reason,
      summary = EXCLUDED.summary, case_input_sha256 = EXCLUDED.case_input_sha256, geometry_sha256 = EXCLUDED.geometry_sha256,
      updated_at = now()
    WHERE hydroflow_cases.status NOT IN ('accepted','rejected','failed','cancelled')
       OR (EXCLUDED.status = 'queued' AND hydroflow_cases.status IN ('failed','cancelled'))`,  // re-queue after cancel/failure
  [w.case_id, w.tag, JSON.stringify(w.inputs), w.mesh_level, w.iterations, w.status, w.stage ?? null, w.reason ?? null,
    JSON.stringify(summary), w.case_input_sha256 ?? null, w.geometry_sha256 ?? null, user]);
}

/** Copy result/fields of a terminal solved case into MinIO once (immutable evidence). */
async function archive(pool: pg.Pool, call: HydroflowCall, store: ObjectStore | undefined, id: string) {
  if (!store) return;
  const { rows } = await pool.query("SELECT status, result_object_key FROM hydroflow_cases WHERE case_id = $1", [id]);
  if (!rows[0] || rows[0].result_object_key || !["accepted", "rejected"].includes(rows[0].status)) return;
  const [result, fields] = await Promise.all([call("GET", `/cases/${id}/result`), call("GET", `/cases/${id}/fields`)]);
  const rk = `cases/${id}/result.json`, fk = `cases/${id}/fields.json`;
  await store.put(rk, Buffer.from(JSON.stringify(result)), "application/json");
  await store.put(fk, Buffer.from(JSON.stringify(fields)), "application/json");
  await pool.query("UPDATE hydroflow_cases SET result_object_key = $2, fields_object_key = $3 WHERE case_id = $1", [id, rk, fk]);
}

export function registerHydroflowRoutes(app: Express, deps: Deps & { hydroflow?: HydroflowCall; hydroflowObjects?: ObjectStore; hydroflowReference?: string }) {
  const { pool } = deps;
  const call = deps.hydroflow ?? hydroflowClient(undefined);
  const ref = referencePack(deps.hydroflowReference ?? path.resolve(process.cwd(), "../../data/hydroflow-reference"));
  const user = (res: Response) => (res.locals.principal as { username?: string } | undefined)?.username ?? null;
  const route = (h: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => h(req, res).catch(next);

  /** Refresh non-terminal cases from the worker (best effort; offline worker leaves rows as they are). */
  async function refresh(id: string) {
    try {
      const w = await call<Row>("GET", `/cases/${id}`);
      await upsertCase(pool, w, null);
      if (TERMINAL.has(String(w.status))) await archive(pool, call, deps.hydroflowObjects, id);
    } catch (error) {
      if (!(error instanceof HydroflowUnavailable)) deps.log.warn({ err: error, case_id: id }, "hydroflow refresh failed");
    }
  }

  app.get("/api/hydroflow/status", route(async (_req, res) => {
    const idx = ref.index();
    let worker: Row | null = null, capabilities: Row | null = null, error: string | null = null;
    try { [worker, capabilities] = await Promise.all([call<Row>("GET", "/health", undefined, 4000), call<Row>("GET", "/capabilities", undefined, 15_000)]); }
    catch (e) { error = (e as Error).message; }
    res.json({ worker_online: !!worker, worker, capabilities: capabilities ?? idx.capabilities ?? null, worker_error: error,
      reference_pack: { available: idx.cases.length > 0, cases: idx.cases.length, models: idx.models.length, generated_at: idx.generated_at ?? null } });
  }));

  app.get("/api/hydroflow/cases", route(async (req, res) => {
    const tag = z.enum(["manual", "doe", "verification", "mesh_study"]).optional().parse(req.query.tag);
    const { rows } = await pool.query("SELECT case_id FROM hydroflow_cases WHERE status IN ('queued','running')");
    await Promise.all(rows.map((r: Row) => refresh(r.case_id as string)));
    const db = (await pool.query(`SELECT * FROM hydroflow_cases ${tag ? "WHERE tag = $1" : ""} ORDER BY created_at DESC`, tag ? [tag] : [])).rows.map((r: Row) => caseRow(r));
    const seen = new Set(db.map((c: Row) => c.case_id));
    const packed = ref.index().cases.filter(c => !seen.has(c.case_id) && (!tag || c.tag === tag)).map(c => ({ ...c, provenance: "reference_pack" }));
    res.json([...db, ...packed]);
  }));

  const caseIn = z.object({ flow_m3_s: z.number().min(6).max(15), opening: z.number().min(0.3).max(1),
    mesh_level: z.number().int().min(0).max(2).default(0), iterations: z.number().int().min(600).max(4000).default(1500),
    tag: z.enum(["manual", "mesh_study"]).default("manual") }).strict();
  app.post("/api/hydroflow/cases", route(async (req, res) => {
    const w = await call<Row>("POST", "/cases", caseIn.parse(req.body));
    await upsertCase(pool, w, user(res));
    res.status(202).json(w);
  }));

  async function getCase(id: string) {
    await refresh(id);
    const { rows } = await pool.query("SELECT * FROM hydroflow_cases WHERE case_id = $1", [id]);
    if (rows[0]) return caseRow(rows[0]);
    const packed = ref.index().cases.find(c => c.case_id === id);
    return packed ? { ...packed, provenance: "reference_pack" } : null;
  }
  app.get("/api/hydroflow/cases/:caseId", route(async (req, res) => {
    const c = await getCase(caseId.parse(req.params.caseId));
    if (!c) return res.status(404).json({ error: "not_found", message: "HydroFlow case not found" });
    res.json(c);
  }));

  for (const kind of ["result", "fields"] as const) {
    app.get(`/api/hydroflow/cases/:caseId/${kind}`, route(async (req, res) => {
      const id = caseId.parse(req.params.caseId);
      const { rows } = await pool.query(`SELECT ${kind}_object_key AS key, status FROM hydroflow_cases WHERE case_id = $1`, [id]);
      if (rows[0]?.key && deps.hydroflowObjects) return res.type("application/json").send(await deps.hydroflowObjects.get(rows[0].key));
      const packed = ref.file(`cases/${id}/${kind}.json`);
      if (packed) return res.json({ ...(packed as Row), provenance: "reference_pack" });
      if (!rows[0]) return res.status(404).json({ error: "not_found", message: "HydroFlow case not found" });
      res.json(await call("GET", `/cases/${id}/${kind}`, undefined, 60_000));
    }));
  }

  app.post("/api/hydroflow/cases/:caseId/cancel", route(async (req, res) => {
    const id = caseId.parse(req.params.caseId);
    const w = await call<Row>("POST", `/cases/${id}/cancel`);
    await upsertCase(pool, w, null);
    res.json(w);
  }));

  app.post("/api/hydroflow/datasets/generate", route(async (req, res) => {
    const body = z.object({ n: z.number().int().min(1).max(96).default(8), skip: z.number().int().min(0).max(512).default(0) }).strict().parse(req.body ?? {});
    const queued = await call<Row[]>("POST", "/datasets/generate", body);
    for (const w of queued) await upsertCase(pool, w, user(res));
    res.status(202).json(queued);
  }));
  app.get("/api/hydroflow/datasets/doe", route(async (_req, res) => {
    try { res.json({ ...(await call<Row>("GET", "/datasets/doe")), provenance: "cfd_solved" }); }
    catch (e) {
      if (!(e instanceof HydroflowUnavailable)) throw e;
      const d = ref.file("dataset.json");
      if (!d) throw e;
      res.json({ ...(d as Row), provenance: "reference_pack" });
    }
  }));

  app.post("/api/hydroflow/models/train", route(async (_req, res) => {
    const m = await call<Row>("POST", "/models/train", {}, 300_000);
    await pool.query(`INSERT INTO hydroflow_models (model_id, summary, deployable, requested_by) VALUES ($1,$2,$3,$4)
      ON CONFLICT (model_id) DO NOTHING`, [m.model_id, JSON.stringify(m), !!m.deployable, user(res)]);
    res.json(m);
  }));
  app.get("/api/hydroflow/models", route(async (_req, res) => {
    const db = (await pool.query("SELECT summary, created_at, requested_by FROM hydroflow_models WHERE model_id LIKE 'gpr-%' ORDER BY created_at DESC")).rows
      .map((r: Row) => ({ ...(r.summary as Row), created_at: r.created_at, requested_by: r.requested_by, provenance: "surrogate_predicted" }));
    const seen = new Set(db.map((m: Row) => m.model_id));
    res.json([...db, ...ref.index().models.filter(m => !seen.has(m.model_id)).map(m => ({ ...m, provenance: "reference_pack" }))]);
  }));
  /** Precomputed surrogate evaluation on a (Q, opening) grid + CFD points: the hill chart works without the worker. */
  app.get("/api/hydroflow/models/:modelId/hill-chart", route(async (req, res) => {
    const id = modelId.parse(req.params.modelId);
    const packed = ref.file(`models/${id}.hill.json`);
    if (packed) return res.json({ ...(packed as Row), provenance: "reference_pack" });
    const q = Array.from({ length: 31 }, (_, i) => 6 + i * 0.3), o = Array.from({ length: 29 }, (_, i) => 0.3 + i * 0.025);
    const points = q.flatMap(a => o.map(b => [a, b]));
    res.json({ model_id: id, flow_m3_s: q, opening: o, grid: await call("POST", `/models/${id}/predict`, { points }, 60_000), provenance: "surrogate_predicted" });
  }));
  app.post("/api/hydroflow/models/:modelId/predict", route(async (req, res) => {
    const id = modelId.parse(req.params.modelId);
    const body = z.object({ points: z.array(z.tuple([z.number(), z.number()])).min(1).max(2000) }).strict().parse(req.body);
    res.json(await call("POST", `/models/${id}/predict`, body, 60_000));
  }));

  /** C8 field AI baseline (POD + GPR on blade-to-blade pressure planes). Stored with the scalar models; listed apart. */
  const fieldModelId = z.string().regex(/^pod-[0-9a-f]{12}$/);
  app.post("/api/hydroflow/fieldmodels/train", route(async (_req, res) => {
    const m = await call<Row>("POST", "/fieldmodels/train", {}, 600_000);
    await pool.query(`INSERT INTO hydroflow_models (model_id, summary, deployable, requested_by) VALUES ($1,$2,$3,$4)
      ON CONFLICT (model_id) DO NOTHING`, [m.model_id, JSON.stringify(m), !!m.deployable, user(res)]);
    res.json(m);
  }));
  app.get("/api/hydroflow/fieldmodels", route(async (_req, res) => {
    const db = (await pool.query("SELECT summary, created_at FROM hydroflow_models WHERE model_id LIKE 'pod-%' ORDER BY created_at DESC")).rows
      .map((r: Row) => ({ ...(r.summary as Row), created_at: r.created_at, provenance: "ai_field_estimate" }));
    const seen = new Set(db.map((m: Row) => m.model_id));
    const packed = ((ref.index().field_models ?? []) as Row[]).filter(m => !seen.has(m.model_id)).map(m => ({ ...m, provenance: "reference_pack" }));
    res.json([...db, ...packed]);
  }));
  app.get("/api/hydroflow/fieldmodels/:modelId/test", route(async (req, res) => {
    const id = fieldModelId.parse(req.params.modelId);
    const packed = ref.file(`fieldmodels/${id}.test.json`);
    if (packed) return res.json({ ...(packed as Row), provenance: "reference_pack" });
    res.json(await call("GET", `/fieldmodels/${id}/test`));
  }));
  app.post("/api/hydroflow/fieldmodels/:modelId/predict", route(async (req, res) => {
    const id = fieldModelId.parse(req.params.modelId);
    const body = z.object({ flow_m3_s: z.number(), opening: z.number() }).strict().parse(req.body);
    res.json(await call("POST", `/fieldmodels/${id}/predict`, body, 60_000));
  }));

  async function saveStudy(s: Row, res: Response) {
    await pool.query(`INSERT INTO hydroflow_studies (study_id, kind, model_id, request, result, requested_by) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (study_id) DO NOTHING`, [s.study_id, s.kind, s.model_id, JSON.stringify(s.request), JSON.stringify(s), user(res)]);
  }
  const knownModel = async (id: string) => {
    if (!(await pool.query("SELECT 1 FROM hydroflow_models WHERE model_id = $1", [id])).rowCount) {
      const packed = ref.index().models.find(m => m.model_id === id);
      if (!packed) throw new HydroflowUpstream(404, { message: "model not found" });
      await pool.query("INSERT INTO hydroflow_models (model_id, summary, deployable) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [id, JSON.stringify(packed), !!packed.deployable]);
    }
  };
  app.post("/api/hydroflow/studies/optimise", route(async (req, res) => {
    const body = z.object({ model_id: modelId, head_m: z.number().min(20).max(90),
      objective: z.enum(["max_power", "max_efficiency", "min_water_for_power", "balanced"]),
      power_target_w: z.number().positive().max(1e8).nullable().optional(), weights: z.tuple([z.number().min(0), z.number().min(0)]).optional() }).strict().parse(req.body);
    await knownModel(body.model_id);
    const s = await call<Row>("POST", "/studies/optimise", body, 120_000);
    await saveStudy(s, res);
    res.json(s);
  }));
  app.post("/api/hydroflow/studies/allocate", route(async (req, res) => {
    const body = z.object({ model_id: modelId, gross_head_m: z.number().min(20).max(90), units_available: z.number().int().min(1).max(4).default(2),
      objective: z.enum(["max_power", "min_water_for_power"]), total_flow_m3_s: z.number().positive().max(60).nullable().optional(),
      power_target_w: z.number().positive().max(1e8).nullable().optional() }).strict().parse(req.body);
    await knownModel(body.model_id);
    const s = await call<Row>("POST", "/studies/allocate", body, 300_000);
    await saveStudy(s, res);
    res.json(s);
  }));
  app.get("/api/hydroflow/studies", route(async (_req, res) => {
    const { rows } = await pool.query(`SELECT study_id, kind, model_id, request, decision, decided_by, decided_at, created_at, requested_by,
      verification FROM hydroflow_studies ORDER BY created_at DESC LIMIT 100`);
    res.json(rows);
  }));
  app.get("/api/hydroflow/studies/:studyId", route(async (req, res) => {
    const id = studyId.parse(req.params.studyId);
    const { rows } = await pool.query("SELECT * FROM hydroflow_studies WHERE study_id = $1", [id]);
    let study = rows[0] ? { ...(rows[0].result as Row), decision: rows[0].decision, decision_note: rows[0].decision_note,
      decided_by: rows[0].decided_by, decided_at: rows[0].decided_at } as Row : null;
    try {   // the worker adds the live verification verdict
      const w = await call<Row>("GET", `/studies/${id}`);
      if (w.verification) {
        await pool.query("UPDATE hydroflow_studies SET verification = $2 WHERE study_id = $1", [id, JSON.stringify(w.verification)]);
        const vid = (w.verification as Row).case_id;
        if (typeof vid === "string") await refresh(vid);
      }
      study = { ...(study ?? w), verification: w.verification };
    } catch (e) {
      if (!(e instanceof HydroflowUnavailable) && !(e instanceof HydroflowUpstream)) throw e;
      if (study && rows[0].verification) study.verification = rows[0].verification;
    }
    if (!study) {
      const packed = ref.index().studies.find(s => s.study_id === id);
      if (!packed) return res.status(404).json({ error: "not_found", message: "HydroFlow study not found" });
      study = { ...packed, provenance: "reference_pack" };
    }
    res.json(study);
  }));
  app.post("/api/hydroflow/studies/:studyId/verify", route(async (req, res) => {
    const id = studyId.parse(req.params.studyId);
    const v = await call<Row>("POST", `/studies/${id}/verify`);
    await pool.query("UPDATE hydroflow_studies SET verification = $2 WHERE study_id = $1", [id, JSON.stringify(v)]);
    if (typeof v.case_id === "string") await refresh(v.case_id);
    res.status(202).json(v);
  }));
  /** Human decision on an advisory recommendation (recorded, auditable). No actuation path exists. */
  app.post("/api/hydroflow/studies/:studyId/decision", route(async (req, res) => {
    const id = studyId.parse(req.params.studyId);
    const body = z.object({ decision: z.enum(["accepted_for_review", "rejected"]), note: z.string().trim().min(3).max(1000) }).strict().parse(req.body);
    const { rowCount } = await pool.query(`UPDATE hydroflow_studies SET decision = $2, decision_note = $3, decided_by = $4, decided_at = now()
      WHERE study_id = $1 AND decision IS NULL`, [id, body.decision, body.note, user(res)]);
    if (!rowCount) return res.status(409).json({ error: "conflict", message: "Study not found or already decided" });
    res.json({ study_id: id, ...body, decided_by: user(res) });
  }));

  app.get("/api/hydroflow/reference", route(async (_req, res) => res.json(ref.index())));
}
