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
    const stored = await storeUpload(pool, deps.uploads, filename, data, user);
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
    const { model, vector } = await intelligence.embedQuery(q);
    res.json({ provenance: "uploaded_unverified", note: "User-uploaded, unverified content; not approved engineering knowledge.",
      results: await searchUploads(pool, q, vector, model) });
  }));
  app.get("/api/uploads", route(async (_req, res) => res.json({ enabled: auth.required && !!deps.uploads, max_bytes: MAX_UPLOAD_BYTES, uploads: await listUploads(pool) })));
  app.get("/api/uploads/:uploadId/content", route(async (req, res) => {
    const u = found(await getUpload(pool, uuid.parse(req.params.uploadId)), "Upload");
    if (!deps.uploads) throw new Unavailable("Object storage is not configured");
    res.set({ "content-type": u.content_type, "content-disposition": `attachment; filename="${u.filename.replace(/"/g, "")}"`,
      "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" }).send(await deps.uploads.get(u.object_key));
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
      limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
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
    res.json(await intelligence.forecast(input)); // advisory, no persistence, events or actuation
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
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    res.json(await listComparisons(pool, limit));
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
    found(await getRun(pool, request.simulation_run_id), "Run");
    const assessment = await intelligence.assess(request);
    await persistAssessment(pool, assessment);
    res.json(assessment);
  }));
  // B5-B7 central assistant: knowledge + run evidence, labelled statements, bounded per-conversation context.
  app.post("/api/assistant/ask", route(async (req, res) => {
    const request = v1.assistantAskRequest.parse(req.body);
    const runId = request.context.simulation_run_id ?? null;
    if (runId) found(await getRun(pool, runId), "Run");
    await ensureKnowledgeIndex(deps);
    const conversationId = request.conversation_id ?? randomUUID();
    // One turn at a time per conversation (single API process): concurrent questions queue instead of colliding on turn_index.
    const result = await serialised(conversationId, async () => {
      const { turnIndex, history } = await conversationContext(pool, conversationId);
      const answer = await intelligence.ask({ question: request.question, conversation_id: conversationId, turn_index: turnIndex,
        context: request.context, history });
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
    const query = v1.knowledgeSearchQuery.parse(req.query);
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

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof ZodError) return res.status(400).json({ error: "invalid_request", issues: error.issues });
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
