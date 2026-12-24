import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { z, ZodError } from "zod";
import { v1 } from "@hydrogrid/contracts";
import { UpstreamError } from "./clients/intelligence.js";
import { ConflictError, assetDetail, assetsGeoJson, syncRegistry } from "./repositories/registry.js";
import { acknowledgeAlarm, deleteRun, getAcknowledgements, getAnomalies, getMetrics, getObservations, getRun, getRunComparisons, getState, getSteps, listRuns } from "./repositories/runs.js";
import { IntegrityError, imageObjectKey, inspectionEvaluation, listAssessments, listInspection, persistAssessment, registryGraph, syncInspection } from "./repositories/inspection.js";
import { getComparison, listComparisons } from "./repositories/comparisons.js";
import { publishRun, runAndPersist, runComparison, type Deps } from "./services/simulation.js";
import { unpublishedRuns } from "./services/outbox.js";
import { csvSeries, deleteUpload, getUpload, indexUpload, listUploads, MAX_UPLOAD_BYTES, searchUploads, storeUpload, UploadRejected } from "./services/uploads.js";
import { DEMO_COMPARISONS, DEMO_RUNS, RESET_PHRASE, resetDemo, seedDemo } from "./services/demo.js";
import { projectForecastHistory } from "./services/forecast.js";
import { ensureKnowledgeIndex, reindexKnowledge } from "./services/knowledge.js";
import { getChunk, listDocuments, searchKnowledge, UNTRUSTED_NOTE } from "./repositories/knowledge.js";
import { conversationContext, getConversation, saveTurn } from "./repositories/assistant.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { BUILTIN_PROJECT, MAX_PROJECT_UPLOAD, ProjectError, approveAssumptions, archiveProject, createProject, deleteProject, datasetPreview, deleteDataset,
  duplicateProject, freezeVersion, getProject, getVersion, ingestFile, listProjects, revokeAssumption, scopedIntelligence, sourceIds, validateProject, versionCase,
  versionScenarios } from "./services/projects.js";
import { cancelJob, createJob, getJob, listJobs, rerunJob } from "./services/jobs.js";
import { reportCsv, reportHtml, versionReport } from "./services/reports.js";
import { findPresentation, listPresentation } from "./services/presentation.js";
import { HydroflowUnavailable, HydroflowUpstream, registerHydroflowRoutes } from "./services/hydroflow.js";
import { changePassword, createUser, deleteUser, setRole, issueToken, listUsers, login, ROLES, verifyToken, type Principal, type Role } from "./services/auth.js";

export type AppOptions = { allowDemoReset: boolean; corsOrigins?: string[]; auth?: { required: boolean; secret?: string } };
class NotFound extends Error {}
class Forbidden extends Error {}
class Unauthorized extends Error {}
class Unavailable extends Error {}
class InsufficientHistory extends Error {}
const uuid = z.string().uuid();
const route = (handler: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => handler(req, res).catch(next);
const found = <T>(value: T | null, what: string): T => { if (value === null) throw new NotFound(`${what} not found`); return value; };

/** Run tasks with the same key one after another; different keys run concurrently. */
function keyedQueue() {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).catch(() => undefined).then(task);
    tails.set(key, run);
    void run.catch(() => undefined).finally(() => { if (tails.get(key) === run) tails.delete(key); });
    return run;
  };
}

export function createApp(deps: Deps, options: AppOptions = { allowDemoReset: false }) {
  const { pool, intelligence } = deps;
  const serialised = keyedQueue();
  const app = express();
  app.use(cors({ origin: options.corsOrigins ?? ["http://localhost:5173", "http://127.0.0.1:5173"] }));
  app.use(express.json({ limit: "1mb" }));

  // Audit: every non-GET request is recorded after it finishes (user, method, path without query, status). Best effort.
  app.use((req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const started = Date.now();
    res.on("finish", () => {
      const p = (res.locals.principal as Principal | undefined) ?? (req.path === "/api/auth/login" && res.statusCode === 200
        ? { username: (req.body as { username?: string })?.username ?? null, role: null } : undefined);
      void pool.query("INSERT INTO audit_events (username, role, method, path, status, duration_ms) VALUES ($1,$2,$3,$4,$5,$6)",
        [p?.username ?? null, p?.role ?? null, req.method, req.path.slice(0, 300), res.statusCode, Date.now() - started])
        .catch(error => deps.log.warn({ err: error }, "audit insert failed"));
    });
    next();
  });

  // Authentication: open routes, then bearer tokens; GET/HEAD need a viewer, anything else an operator.
  const auth = options.auth ?? { required: false };
  const OPEN = new Set(["/api/health", "/api/ready", "/api/auth/login", "/api/auth/config"]);
  const principal = (req: Request): Principal | null => {
    const h = req.header("authorization");
    // <img> tags cannot send headers, so read-only requests may pass the token as ?access_token=.
    const q = ["GET", "HEAD"].includes(req.method) && typeof req.query.access_token === "string" ? req.query.access_token : undefined;
    const token = h?.startsWith("Bearer ") ? h.slice(7) : q;
    return token && auth.secret ? verifyToken(auth.secret, token) : null;
  };
  app.get("/api/auth/config", (_req, res) => res.json({ required: auth.required, roles: ROLES }));
  app.post("/api/auth/login", route(async (req, res) => {
    if (!auth.secret) throw new Unavailable("Authentication is not configured (AUTH_SECRET)");
    const body = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(256) }).strict().parse(req.body);
    const p = await login(pool, body.username, body.password);
    if (!p) throw new Unauthorized("Invalid username or password");
    res.json({ username: p.username, role: p.role, ...issueToken(auth.secret, p) });
  }));
  app.use((req, res, next) => {
    if (!auth.required || OPEN.has(req.path) || req.method === "OPTIONS") return next();
    const p = principal(req);
    if (!p) return res.status(401).json({ error: "unauthorized", message: "Sign in required" });
    if (!["GET", "HEAD"].includes(req.method) && p.role !== "operator" && req.path !== "/api/auth/password") return res.status(403).json({ error: "forbidden", message: "Operator role required" });
    res.locals.principal = p;
    next();
  });
  app.get("/api/auth/me", (req, res) => {
    const p = principal(req);
    res.json(p ? { authenticated: true, ...p, required: auth.required } : { authenticated: false, required: auth.required });
  });
  // Uploads: operator only and only with authentication on (architecture: authorization before uploads).
  app.post("/api/uploads", express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), route(async (req, res) => {
    if (!auth.required) throw new Forbidden("Uploads are disabled until authentication is enabled (AUTH_REQUIRED=true)");
    if (!deps.uploads) throw new Unavailable("Object storage is not configured");
    const filename = z.string().min(1).max(200).parse(req.query.filename);
    const user = (res.locals.principal as Principal).username;
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const projectId = z.string().uuid().default(BUILTIN_PROJECT).parse(req.query.project_id);
    const stored = await storeUpload(pool, deps.uploads, filename, data, user);
    await pool.query("UPDATE uploads SET project_id = $2 WHERE upload_id = $1", [stored.upload_id, projectId]);
    const index = await indexUpload(pool, intelligence.uploadChunks?.bind(intelligence), stored, data).catch(error => {
      deps.log.warn({ err: error, upload: stored.upload_id }, "upload stored but not indexed");
      return { indexed_chunks: 0, reason: "indexing failed" };
    });
    res.status(201).json({ ...stored, ...index });
  }));
  app.delete("/api/uploads/:uploadId", route(async (req, res) => {
    if (!deps.uploads) throw new Unavailable("Object storage is not configured");
    if (!(await deleteUpload(pool, deps.uploads, uuid.parse(req.params.uploadId)))) throw new NotFound("Upload not found");
    res.status(204).end();
  }));
  app.get("/api/uploads/:uploadId/series", route(async (req, res) => {
    const u = found(await getUpload(pool, uuid.parse(req.params.uploadId)), "Upload");
    if (u.content_type !== "text/csv") throw new Forbidden("Only CSV uploads can be plotted");
    if (!deps.uploads) throw new Unavailable("Object storage is not configured");
    res.json({ provenance: "uploaded_unverified", filename: u.filename, ...csvSeries((await deps.uploads.get(u.object_key)).toString("utf8")) });
  }));
  app.get("/api/uploads/search", route(async (req, res) => {
    const q = z.string().trim().min(2).max(500).parse(req.query.q);
    const projectId = z.string().uuid().default(BUILTIN_PROJECT).parse(req.query.project_id);
    const { model, vector } = await intelligence.embedQuery(q);
    res.json({ provenance: "uploaded_unverified", note: "User-uploaded, unverified content; not approved engineering knowledge.",
      results: await searchUploads(pool, q, vector, model, 8, projectId) });
  }));
  app.get("/api/uploads", route(async (req, res) => res.json({ enabled: auth.required && !!deps.uploads, max_bytes: MAX_UPLOAD_BYTES,
    uploads: await listUploads(pool, z.string().uuid().default(BUILTIN_PROJECT).parse(req.query.project_id)) })));
  app.get("/api/uploads/:uploadId/content", route(async (req, res) => {
    const u = found(await getUpload(pool, uuid.parse(req.params.uploadId)), "Upload");
    if (!deps.uploads) throw new Unavailable("Object storage is not configured");
    res.set({ "content-type": u.content_type, "content-disposition": `attachment; filename="${u.filename.replace(/"/g, "")}"`,
      "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" }).send(await deps.uploads.get(u.object_key));
  }));
  // Presentation files (poster, SRS, recorded demo): read-only from the local presentation folder.
  app.get("/api/presentation", route(async (_req, res) => { res.json(await listPresentation()); }));
  app.get("/api/presentation/files/:name", route(async (req, res) => {
    const f = await findPresentation(String(req.params.name));
    if (!f) throw new NotFound("Presentation file not found");
    const name = path.basename(f.full).replace(/"/g, "");
    const headers: Record<string, string> = { "x-content-type-options": "nosniff", "content-type": f.type,
      "content-disposition": `${req.query.download === "1" ? "attachment" : "inline"}; filename="${name}"` };
    if (f.kind === "page") headers["content-security-policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
    res.set(headers);
    await new Promise<void>((resolve, reject) => res.sendFile(f.full, { dotfiles: "deny", headers }, e => (e && !res.headersSent ? reject(e) : resolve())));
  }));
  // Any signed-in user may change their own password (POST is allowed for viewers on this route only).
  app.post("/api/auth/password", route(async (req, res) => {
    const p = principal(req);
    if (!p) throw new Unauthorized("Sign in required");
    const body = z.object({ current_password: z.string().min(1).max(256), new_password: z.string().min(12).max(256) }).strict().parse(req.body);
    if (!(await changePassword(pool, p.username, body.current_password, body.new_password))) throw new Unauthorized("Current password is wrong");
    res.status(204).end();
  }));
  app.get("/api/audit", route(async (req, res) => {
    if (auth.required && principal(req)?.role !== "operator") throw new Forbidden("Operator role required");
    const limit = z.coerce.number().int().min(1).max(500).default(100).parse(req.query.limit);
    res.json((await pool.query("SELECT audit_id, occurred_at, username, role, method, path, status, duration_ms FROM audit_events ORDER BY audit_id DESC LIMIT $1", [limit])).rows);
  }));
  // Operators manage other accounts; never their own (no self-lockout). Tokens already issued stay valid until expiry.
  const otherUser = (req: Request) => {
    const p = principal(req);
    if (p?.role !== "operator") throw new Forbidden("Operator role required");
    const name = z.string().regex(/^[a-z0-9_.-]{3,32}$/).parse(req.params.username);
    if (name === p.username) throw new Forbidden("You cannot change or delete your own account");
    return name;
  };
  app.patch("/api/auth/users/:username", route(async (req, res) => {
    const name = otherUser(req);
    const { role } = z.object({ role: z.enum(["viewer", "operator"]) }).strict().parse(req.body);
    if (!(await setRole(pool, name, role))) throw new NotFound("User not found");
    res.json({ username: name, role });
  }));
  app.delete("/api/auth/users/:username", route(async (req, res) => {
    if (!(await deleteUser(pool, otherUser(req)))) throw new NotFound("User not found");
    res.status(204).end();
  }));
  app.get("/api/auth/users", route(async (req, res) => {
    if (principal(req)?.role !== "operator") throw new Forbidden("Operator role required");
    res.json(await listUsers(pool));
  }));
  app.post("/api/auth/users", route(async (req, res) => {
    if (principal(req)?.role !== "operator") throw new Forbidden("Operator role required");
    const body = z.object({ username: z.string().regex(/^[a-z0-9_.-]{3,32}$/), password: z.string().min(12).max(256),
      role: z.enum(["viewer", "operator"]) }).strict().parse(req.body);
    await createUser(pool, body.username, body.password, body.role as Role).catch(e => {
      if ((e as { code?: string }).code === "23505") throw new ConflictError("User already exists");
      throw e;
    });
    res.status(201).json({ username: body.username, role: body.role });
  }));

  app.get("/health", (_req, res) => res.json({ status: "ok", service: "api", mode: "synthetic" }));
  app.get("/api/ready", route(async (_req, res) => {
    const [db, migrations, registry, engine] = await Promise.all([
      pool.query("SELECT 1").then(() => true, () => false),
      pool.query<{ v: number }>("SELECT max(version) AS v FROM schema_migrations").then(r => r.rows[0].v, () => null),
      pool.query<{ n: string }>("SELECT count(*) AS n FROM registry_assets").then(r => Number(r.rows[0].n), () => 0),
      intelligence.health(),
    ]);
    const assistant = await (intelligence.llmStatus?.() ?? Promise.resolve(null)).catch(() => null);
    const unpublished_runs = db ? await unpublishedRuns(pool).catch(() => null) : null;
    const ready = db && migrations !== null && registry > 0 && engine;
    // unpublished_runs: persisted runs whose MQTT event is still pending outbox retry (informational, not a readiness gate).
    res.status(ready ? 200 : 503).json({ ready, database: db, schema_version: migrations, registry_assets: registry, intelligence: engine, assistant, unpublished_runs });
  }));
  // R1/R2: synthetic display geography, deterministic per engine build, so cached for the process lifetime.
  const geoCache = new Map<string, unknown>();
  const cachedGeo = (key: "terrain" | "catchments") => route(async (_req, res) => {
    const load = intelligence[key];
    if (!load) throw new NotFound(`${key} not available`);
    if (!geoCache.has(key)) geoCache.set(key, await load.call(intelligence));
    res.set("Cache-Control", "public, max-age=3600").json(geoCache.get(key));
  });
  app.get("/api/geography/terrain", cachedGeo("terrain"));
  app.get("/api/geography/catchments", cachedGeo("catchments"));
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
      limit: z.coerce.number().int().min(1).max(200).default(50), project_id: z.string().uuid().optional(),
      version_id: z.string().uuid().optional() }).parse(req.query);
    res.json(await listRuns(pool, q));
  }));
  app.get("/api/runs/:runId", route(async (req, res) => res.json(found(await getRun(pool, uuid.parse(req.params.runId)), "Run"))));
  app.post("/api/runs/:runId/forecast", route(async (req, res) => {
    const id = uuid.parse(req.params.runId);
    const q = v1.forecastRequest.parse(req.body);
    const run = found(await getRun(pool, id), "Run");
    if (q.as_of_step > run.duration_hours - 1)
      throw new InsufficientHistory(`Run has ${run.duration_hours} completed steps; as_of_step must be at most ${run.duration_hours - 1}`);
    // SQL bounds the source data: no future history, summaries or fault plans cross the service boundary.
    const history = projectForecastHistory(await getSteps(pool, id, q.as_of_step - 23, q.as_of_step));
    const dispatch_mode = q.dispatch_mode ?? run.dispatch_mode;
    const input = v1.forecastInput.parse({schema_version:"1.0.0",simulation_run_id:id,scenario_id:run.scenario_id,
      as_of_step:q.as_of_step,dispatch_mode,objective:q.objective,history,
      manual_pump_fraction:dispatch_mode==="manual" ? (q.manual_pump_fraction ?? run.manual_pump_fraction ?? null) : null});
    // Project runs forecast against their own frozen version (bundle); HG-001 runs use the built-in configuration.
    const scoped = (run as { project_id?: string }).project_id !== BUILTIN_PROJECT && (run as { version_id?: string | null }).version_id
      ? (await scopedIntelligence(deps, (run as { version_id: string }).version_id)).client : intelligence;
    res.json(await scoped.forecast(input)); // advisory, no persistence, events or actuation
  }));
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
  app.delete("/api/runs/:runId", route(async (req, res) => {
    const outcome = await deleteRun(pool, uuid.parse(req.params.runId));
    if (outcome === "missing") throw new NotFound("Run not found");
    if (outcome === "in_comparison") throw new ConflictError("Run is part of a saved comparison; reset the demo or keep it");
    res.status(204).end();
  }));
  app.post("/api/runs/:runId/publish", route(async (req, res) => {
    const run = found(await getRun(pool, uuid.parse(req.params.runId)), "Run");
    const published = await publishRun(deps, { ...run, start_utc: run.start_utc.toISOString(), end_utc: run.end_utc.toISOString() });
    res.status(published ? 200 : 503).json({ event_published: published });
  }));

  // Mode comparison on identical inputs (export vs recirculation); IDs are deterministic.
  app.post("/api/comparisons", route(async (req, res) => {
    const id = await runComparison(deps, v1.comparisonRequest.parse(req.body));
    res.status(201).json(await getComparison(pool, id));
  }));
  app.get("/api/comparisons", route(async (req, res) => {
    const { limit, project_id } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), project_id: z.string().uuid().optional() }).parse(req.query);
    res.json(await listComparisons(pool, limit, project_id));
  }));
  // Deletes the comparison record only (comparison_runs cascade); its runs stay and can then be deleted one by one.
  app.delete("/api/comparisons/:comparisonId", route(async (req, res) => {
    const { rowCount } = await pool.query("DELETE FROM comparisons WHERE comparison_id = $1", [uuid.parse(req.params.comparisonId)]);
    if (!rowCount) throw new NotFound("Comparison not found");
    res.status(204).end();
  }));
  app.get("/api/comparisons/:comparisonId", route(async (req, res) =>
    res.json(found(await getComparison(pool, uuid.parse(req.params.comparisonId)), "Comparison"))));

  // M6 monitoring evidence: simulated observations and detector anomalies (detectors never see truth)
  // Operator acknowledgement of detector alarms: a human record only, never actuation or a detector change.
  app.get("/api/runs/:runId/acknowledgements", route(async (req, res) => res.json(await getAcknowledgements(pool, uuid.parse(req.params.runId)))));
  app.post("/api/anomalies/:anomalyId/acknowledge", route(async (req, res) => {
    const { note } = z.object({ note: z.string().trim().max(1000).default("") }).strict().parse(req.body ?? {});
    const user = (res.locals.principal as Principal | undefined)?.username ?? "local (auth off)";
    res.json(found(await acknowledgeAlarm(pool, uuid.parse(req.params.anomalyId), user, note), "Alarm"));
  }));
  app.get("/api/runs/:runId/anomalies", route(async (req, res) => {
    const id = uuid.parse(req.params.runId);
    found(await getRun(pool, id), "Run");
    res.json(await getAnomalies(pool, id));
  }));
  app.get("/api/runs/:runId/observations", route(async (req, res) => {
    const id = uuid.parse(req.params.runId);
    const q = z.object({ asset_code: z.string().regex(/^HG001-P[1-4]-[A-Z]{3}\d{3}$/).optional(), metric_code: z.string().min(1).optional(),
      step: z.coerce.number().int().min(0).max(71).optional() }).parse(req.query);
    found(await getRun(pool, id), "Run");
    res.json(await getObservations(pool, id, q));
  }));
  app.get("/api/runs/:runId/comparisons", route(async (req, res) => {
    const id = uuid.parse(req.params.runId);
    found(await getRun(pool, id), "Run");
    res.json(await getRunComparisons(pool, id));
  }));
  app.get("/api/registry/graph", route(async (_req, res) => res.json(await registryGraph(pool))));

  // Inspection imagery (synthetic, private object storage; metadata in PostgreSQL)
  const objects = () => { if (!deps.objects) throw new Unavailable("Object storage is not configured (MINIO_ROOT_USER/PASSWORD)"); return deps.objects; };
  app.post("/api/inspection/sync", route(async (_req, res) => res.json(await syncInspection(pool, objects(), await intelligence.inspectionCatalog()))));
  app.get("/api/inspection/images", route(async (req, res) => {
    const q = z.object({ asset_code: z.string().optional(), phase: z.coerce.number().int().min(1).max(4).optional() }).parse(req.query);
    res.json(await listInspection(pool, q));
  }));
  app.get("/api/inspection/evaluation", route(async (_req, res) => res.json(await inspectionEvaluation(pool))));
  app.get("/api/inspection/images/:imageId/content", route(async (req, res) => {
    const key = found(await imageObjectKey(pool, uuid.parse(req.params.imageId)), "Image");
    res.type("image/png").set("Cache-Control", "private, max-age=3600").send(await objects().get(key));
  }));

  // Central AI: deterministic assistant over persisted evidence; assessments are stored, nothing is actuated
  app.post("/api/assistant", route(async (req, res) => {
    const request = v1.assessRequest.parse(req.body);
    const assessed = found(await getRun(pool, request.simulation_run_id), "Run") as { project_id?: string; version_id?: string | null };
    // Project runs: simulate inside the run's own version bundle and read that version's registry graph.
    const assessment = assessed.project_id && assessed.project_id !== BUILTIN_PROJECT && assessed.version_id
      ? await (await scopedIntelligence(deps, assessed.version_id)).client.assess(request, assessed.version_id)
      : await intelligence.assess(request);
    await persistAssessment(pool, assessment);
    res.json(assessment);
  }));
  // B5-B7 central assistant: knowledge + run evidence, labelled statements, bounded per-conversation context.
  app.post("/api/assistant/ask", route(async (req, res) => {
    const request = v1.assistantAskRequest.parse(req.body);
    const runId = request.context.simulation_run_id ?? null;
    const run = runId ? found(await getRun(pool, runId), "Run") as { project_id?: string; version_id?: string | null } : null;
    // Project scope: a run fixes the project; evidence, knowledge and the registry graph never cross projects.
    const projectId = run?.project_id ?? request.project_id ?? BUILTIN_PROJECT;
    if (request.project_id && projectId !== request.project_id) throw new ProjectError(409, "The selected run belongs to another project");
    const scope = await pool.query<{ builtin: boolean; version_id: string | null; project_code: string; data_mode: "synthetic" | "measured" | "mixed" }>(
      `SELECT p.builtin, p.project_code, p.data_mode, (SELECT version_id FROM project_versions v WHERE v.project_id = p.project_id ORDER BY version_number DESC LIMIT 1) AS version_id
         FROM projects p WHERE p.project_id = $1`, [projectId]);
    if (!scope.rowCount) throw new NotFound("Project not found");
    const versionId = run?.version_id ?? scope.rows[0].version_id;
    const builtin = scope.rows[0].builtin;
    // Without a frozen version a project has no registry; never fall back to HG-001 evidence.
    if (!builtin && !versionId) throw new ProjectError(409, "This project has no frozen twin version yet");
    const sourceMap = !builtin && versionId ? sourceIds((await getVersion(pool, versionId)) ?? { bundle: null }) : {};
    if (builtin) await ensureKnowledgeIndex(deps);
    const conversationId = request.conversation_id ?? randomUUID();
    // One turn at a time per conversation (single API process): concurrent questions queue instead of colliding on turn_index.
    const result = await serialised(conversationId, async () => {
      const { turnIndex, history } = await conversationContext(pool, conversationId);
      const owner = await pool.query<{ project_id: string | null }>(
        "UPDATE assistant_conversations SET project_id = COALESCE(project_id, $2) WHERE conversation_id = $1 RETURNING project_id", [conversationId, projectId]);
      if (owner.rows[0]?.project_id && owner.rows[0].project_id !== projectId) throw new ProjectError(409, "This conversation belongs to another project");
      const answer = await intelligence.ask({ question: request.question, conversation_id: conversationId, turn_index: turnIndex,
        context: request.context, history, project_id: projectId, version_id: versionId, builtin,
        project_code: scope.rows[0].project_code, data_mode: scope.rows[0].data_mode, source_ids: sourceMap });
      await saveTurn(pool, answer);
      return answer;
    });
    res.json(result);
  }));
  app.get("/api/assistant/conversations/:conversationId", route(async (req, res) =>
    res.json(found(await getConversation(pool, uuid.parse(req.params.conversationId)), "Conversation"))));
  app.get("/api/runs/:runId/assessments", route(async (req, res) => res.json(await listAssessments(pool, uuid.parse(req.params.runId)))));

  // B4 knowledge index (RAG): allowlisted engineering documents in pgvector; retrieved text is untrusted data.
  app.post("/api/knowledge/reindex", route(async (_req, res) => res.json(await reindexKnowledge(deps))));
  app.get("/api/knowledge/documents", route(async (_req, res) => res.json(await listDocuments(pool))));
  app.get("/api/knowledge/chunks/:chunkId", route(async (req, res) =>
    res.json({ ...found(await getChunk(pool, uuid.parse(req.params.chunkId)), "Chunk"), untrusted_content: true })));
  app.get("/api/knowledge/search", route(async (req, res) => {
    const { project_id: scopeProject, ...rest } = req.query as Record<string, unknown>;
    const query = v1.knowledgeSearchQuery.parse(rest);
    if (scopeProject !== undefined && z.string().uuid().parse(scopeProject) !== BUILTIN_PROJECT) {
      // The approved corpus documents HG-001 only; other projects have no approved engineering knowledge yet.
      res.json(v1.knowledgeSearchResult.parse({ query: query.q, embedding_model: "none", results: [], untrusted_content: true,
        note: `${UNTRUSTED_NOTE} No approved engineering knowledge is registered for this project; the HG-001 corpus is not used.` }));
      return;
    }
    await ensureKnowledgeIndex(deps);
    const { model, vector } = await intelligence.embedQuery(query.q);
    const results = await searchKnowledge(pool, query, vector, model);
    res.json(v1.knowledgeSearchResult.parse({ query: query.q, embedding_model: model, results, untrusted_content: true, note: UNTRUSTED_NOTE }));
  }));

  // Demo preparation and reset (synthetic data only; registry and schema are never touched)
  app.get("/api/demo", (_req, res) => res.json({
    reset_enabled: options.allowDemoReset, reset_phrase: RESET_PHRASE,
    comparisons: DEMO_COMPARISONS.map(({ key, title, request }) => ({ key, title, request })),
    runs: DEMO_RUNS.map(({ key, title, request }) => ({ key, title, request })),
  }));
  app.post("/api/demo/seed", route(async (_req, res) => res.json(await seedDemo(deps))));
  app.post("/api/demo/reset", route(async (req, res) => {
    if (!options.allowDemoReset) throw new Forbidden("Demo reset is disabled (set ALLOW_DEMO_RESET=true for local demos)");
    const body = z.object({ confirm: z.literal(RESET_PHRASE), reseed: z.boolean().default(false) }).strict().parse(req.body);
    const reset = await resetDemo(deps);
    res.json({ ...reset, seeded: body.reseed ? await seedDemo(deps) : null });
  }));

  // ---- Project Studio (HG-PDS v1.0) -----------------------------------------------------------------------
  const user = (res: Response) => (res.locals.principal as Principal | undefined)?.username ?? null;
  const pdsClient = () => { if (!intelligence.pds) throw new Unavailable("Project Studio needs the HG-PDS intelligence endpoints"); return intelligence.pds; };
  let catalogueCache: unknown;
  app.get("/api/pds/catalogue", route(async (_req, res) => res.json(catalogueCache ??= await pdsClient().catalogue())));
  app.get("/api/pds/packages/:kind", route(async (req, res) => {
    const kind = z.enum(["blank", "hg001", "hg003", "invalid", "xlsx", "xlsx-hg001", "dictionary"]).parse(req.params.kind);
    const pkg = await pdsClient().package(kind);
    res.set({ "content-type": pkg.contentType, "content-disposition": pkg.disposition }).send(pkg.data);
  }));
  app.get("/api/projects", route(async (req, res) => res.json(await listProjects(pool, req.query.archived === "true"))));
  app.post("/api/projects", route(async (req, res) => {
    const body = z.object({ project_code: z.string().regex(/^[A-Z]{2,4}-\d{3}$/).optional(), name: z.string().trim().min(1).max(120),
      description: z.string().max(2000).optional(), data_mode: z.enum(["synthetic", "measured", "mixed"]).default("synthetic") }).strict().parse(req.body);
    const id = await createProject(pool, body, user(res), auth.required);
    res.status(201).json(await getProject(pool, id));
  }));
  app.get("/api/projects/:projectId", route(async (req, res) => res.json(found(await getProject(pool, uuid.parse(req.params.projectId)), "Project"))));
  app.patch("/api/projects/:projectId", route(async (req, res) => {
    const id = uuid.parse(req.params.projectId);
    const body = z.object({ name: z.string().trim().min(1).max(120).optional(), description: z.string().max(2000).optional() }).strict().parse(req.body);
    const p = found(await getProject(pool, id), "Project");
    if (p.builtin) throw new ProjectError(403, "The built-in HG-001 project is read-only");
    await pool.query("UPDATE projects SET name = COALESCE($2, name), description = COALESCE($3, description), updated_at = now() WHERE project_id = $1",
      [id, body.name ?? null, body.description ?? null]);
    res.json(await getProject(pool, id));
  }));
  app.post("/api/projects/:projectId/duplicate", route(async (req, res) => {
    const body = z.object({ project_code: z.string().regex(/^[A-Z]{2,4}-\d{3}$/).optional(), name: z.string().trim().min(1).max(120).optional() }).strict().parse(req.body ?? {});
    const id = await serialised("projects", () => duplicateProject(deps, uuid.parse(req.params.projectId), body, user(res)));
    res.status(201).json(await getProject(pool, id));
  }));
  app.post("/api/projects/:projectId/archive", route(async (req, res) => {
    const { archived } = z.object({ archived: z.boolean().default(true) }).strict().parse(req.body ?? {});
    await archiveProject(pool, uuid.parse(req.params.projectId), archived);
    res.json(await getProject(pool, uuid.parse(req.params.projectId)));
  }));
  // Permanent: removes the project, its versions, runs and files. The built-in HG-001 is refused (403).
  app.delete("/api/projects/:projectId", route(async (req, res) => {
    const id = uuid.parse(req.params.projectId);
    const { confirm } = z.object({ confirm: z.string() }).parse(req.query);
    const p = found(await getProject(pool, id), "Project");
    if (p.builtin) throw new ProjectError(403, "The built-in HG-001 project cannot be deleted");
    if (confirm !== p.project_code) throw new ProjectError(400, `Confirm by passing the project code (${p.project_code})`);
    res.json(await serialised("projects", () => serialised(`project:${id}`, () => deleteProject(deps, id))));
  }));
  app.post("/api/projects/:projectId/files", express.raw({ type: () => true, limit: MAX_PROJECT_UPLOAD }), route(async (req, res) => {
    const id = uuid.parse(req.params.projectId);
    const filename = z.string().min(1).max(200).parse(req.query.filename);
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const result = await serialised(`project:${id}`, () => ingestFile(deps, id, filename, data, user(res)));
    // An L1-rejected file is still recorded (with its reason) but the request is unprocessable: 422, same body.
    res.status(result.status === "rejected" ? 422 : 201).json(result);
  }));
  app.get("/api/projects/:projectId/datasets/preview", route(async (req, res) => {
    const path = z.string().min(1).max(200).parse(req.query.path);
    const limit = z.coerce.number().int().min(1).max(500).default(50).parse(req.query.limit ?? 50);
    res.json(found(await datasetPreview(pool, uuid.parse(req.params.projectId), path, limit), "Dataset"));
  }));
  app.delete("/api/projects/:projectId/datasets", route(async (req, res) => {
    await deleteDataset(pool, uuid.parse(req.params.projectId), z.string().min(1).max(200).parse(req.query.path));
    res.status(204).end();
  }));
  app.post("/api/projects/:projectId/validate", route(async (req, res) => {
    const id = uuid.parse(req.params.projectId);
    res.json(await serialised(`project:${id}`, () => validateProject(deps, id, user(res))));
  }));
  app.post("/api/projects/:projectId/assumptions", route(async (req, res) => {
    const { items } = z.object({ items: z.array(z.object({ parameter: z.string().min(3).max(200), value: z.union([z.number().finite(), z.boolean(), z.string().max(500), z.array(z.number().finite()).max(400)]),
      unit: z.string().max(40).nullable().optional(), justification: z.string().trim().min(3).max(1000) }).strict()).min(1).max(200) }).strict().parse(req.body);
    await approveAssumptions(pool, uuid.parse(req.params.projectId), items, user(res));
    res.json(await getProject(pool, uuid.parse(req.params.projectId)));
  }));
  app.delete("/api/projects/:projectId/assumptions", route(async (req, res) => {
    await revokeAssumption(pool, uuid.parse(req.params.projectId), z.string().min(3).max(200).parse(req.query.parameter));
    res.status(204).end();
  }));
  app.post("/api/projects/:projectId/versions", route(async (req, res) => {
    const id = uuid.parse(req.params.projectId);
    const { label } = z.object({ label: z.string().trim().min(1).max(40).optional() }).strict().parse(req.body ?? {});
    res.status(201).json(await serialised(`project:${id}`, () => freezeVersion(deps, id, label, user(res))));
  }));
  const version = async (id: string) => found(await getVersion(pool, uuid.parse(id)), "Version");
  app.get("/api/versions/:versionId", route(async (req, res) => {
    const v = await version(req.params.versionId);
    const b = v.bundle as Record<string, unknown> | null;
    res.json({ version_id: v.version_id, project_id: v.project_id, project_code: v.project_code, builtin: v.builtin, version_number: v.version_number,
      label: v.label, normalized_sha256: v.normalized_sha256, bundle_sha256: v.bundle_sha256, approvals: v.approvals, summary: v.summary,
      dataset_hashes: v.dataset_hashes, created_by: v.created_by, created_at: v.created_at, registry_case: versionCase(v),
      source_ids: sourceIds(v),
      configuration: b ? { case: b["case.json"], dispatch: b["config/dispatch.json"], geography: b["geography.json"],
        service_storage: (b["config/water_network.json"] as { service_storage?: unknown })?.service_storage } : null });
  }));
  app.get("/api/versions/:versionId/report", route(async (req, res) => {
    const format = z.enum(["json", "csv", "html"]).default("json").parse(req.query.format);
    const r = found(await versionReport(pool, uuid.parse(req.params.versionId)), "Version");
    const name = `${r.project.project_code}-v${r.version.version_number}-report`;
    if (format === "json") return void res.json(r);
    res.setHeader("content-disposition", `${format === "csv" ? "attachment" : "inline"}; filename="${name.replace(/[^\w.-]/g, "_")}.${format}"`);
    if (format === "csv") return void res.type("text/csv; charset=utf-8").send(reportCsv(r));
    res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'");
    res.type("html").send(reportHtml(r));
  }));
  app.get("/api/versions/:versionId/scenarios", route(async (req, res) => res.json(await versionScenarios(deps, uuid.parse(req.params.versionId)))));
  app.get("/api/versions/:versionId/assets", route(async (req, res) => {
    const v = await version(req.params.versionId);
    const phase = req.query.phase === undefined ? undefined : z.coerce.number().int().min(1).max(4).parse(req.query.phase);
    res.json(await assetsGeoJson(pool, phase, versionCase(v)));
  }));
  // U2: display terrain scoped to the version. HG-001 serves its synthetic DEM; a project serves the grid resampled from its own
  // uploaded DEM at freeze time. Never another project's geometry: without a project DEM the answer says so and the map stays flat.
  app.get("/api/versions/:versionId/terrain", route(async (req, res) => {
    const v = await version(req.params.versionId);
    res.set("Cache-Control", "private, max-age=3600");
    if (v.builtin) {
      if (!intelligence.terrain) throw new NotFound("terrain not available");
      if (!geoCache.has("terrain")) geoCache.set("terrain", await intelligence.terrain());
      return void res.json({ available: true, source: "builtin_synthetic", grid: geoCache.get("terrain") });
    }
    const b = v.bundle as Record<string, unknown> | null;
    const grid = b?.["display/terrain.json"];
    if (grid) return void res.json({ available: true, source: "project_dem", grid });
    const demDeclared = (b?.["geography.json"] as { dem_resolution_m?: number | null } | undefined)?.dem_resolution_m != null;
    res.json({ available: false, source: "flat_fallback", grid: null,
      reason: demDeclared ? "This version was frozen before DEM display support. Freeze a new version to render its uploaded DEM."
        : "This version has no uploaded DEM (01_watershed/dem.tif)." });
  }));
  app.get("/api/versions/:versionId/graph", route(async (req, res) => res.json(await registryGraph(pool, versionCase(await version(req.params.versionId))))));
  app.post("/api/projects/:projectId/jobs", route(async (req, res) => {
    const id = uuid.parse(req.params.projectId);
    const body = z.object({ version_id: z.string().uuid(), kind: z.enum(["run", "comparison"]).default("run"), request: z.record(z.unknown()) }).strict().parse(req.body);
    const request = body.kind === "run" ? v1.runRequest.parse(body.request) : v1.comparisonRequest.parse(body.request);
    // Reject unknown scenarios up front instead of queueing a job that can only fail.
    const known = (await versionScenarios(deps, body.version_id)) as { scenario_id: string }[];
    if (!known.some(s => s.scenario_id === request.scenario_id))
      throw new ProjectError(422, `Scenario ${request.scenario_id} is not defined in this version (${known.map(s => s.scenario_id).join(", ")})`);
    const jobId = await createJob(pool, id, body.version_id, body.kind, request, user(res));
    res.status(202).json(await getJob(pool, jobId));
  }));
  app.get("/api/projects/:projectId/jobs", route(async (req, res) => res.json(await listJobs(pool, uuid.parse(req.params.projectId)))));
  app.get("/api/jobs/:jobId", route(async (req, res) => res.json(found(await getJob(pool, uuid.parse(req.params.jobId)), "Job"))));
  app.post("/api/jobs/:jobId/cancel", route(async (req, res) => {
    const status = await cancelJob(pool, uuid.parse(req.params.jobId));
    if (!status) throw new ProjectError(409, "Job is not queued or running");
    res.json(await getJob(pool, uuid.parse(req.params.jobId)));
  }));
  app.post("/api/jobs/:jobId/rerun", route(async (req, res) => res.status(202).json(await getJob(pool, await rerunJob(pool, uuid.parse(req.params.jobId), user(res))))));

  registerHydroflowRoutes(app, deps);

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof HydroflowUnavailable) return res.status(503).json({ error: "hydroflow_unavailable", message: error.message });
    if (error instanceof HydroflowUpstream) return res.status(error.status >= 500 ? 502 : error.status).json({ error: "hydroflow", detail: error.detail });
    if (error instanceof ZodError) return res.status(400).json({ error: "invalid_request", issues: error.issues });
    if (error instanceof ProjectError) return res.status(error.status).json({ error: "project", message: error.message });
    if (error instanceof NotFound) return res.status(404).json({ error: "not_found", message: error.message });
    if (error instanceof InsufficientHistory) return res.status(422).json({ error: "insufficient_history", message: error.message });
    if (error instanceof Forbidden) return res.status(403).json({ error: "forbidden", message: error.message });
    if (error instanceof Unauthorized) return res.status(401).json({ error: "unauthorized", message: error.message });
    if (error instanceof UploadRejected) return res.status(422).json({ error: "upload_rejected", message: error.message });
    if ((error as { type?: string }).type === "entity.too.large") return res.status(413).json({ error: "too_large", message: "File too large" });
    if (error instanceof Unavailable) return res.status(503).json({ error: "unavailable", message: error.message });
    if (error instanceof IntegrityError) return res.status(502).json({ error: "integrity_check_failed", message: error.message });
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
