import { z } from "zod";
import { v1 } from "@hydrogrid/contracts";

/** Non-2xx or unreachable intelligence service. `status` is the upstream HTTP status (0 = unreachable). */
export class UpstreamError extends Error {
  constructor(public status: number, public detail: unknown) {
    super(`Intelligence service error ${status}`);
  }
}

export const llmStatus = z.object({ llm_enabled: z.boolean(), provider: z.string(), model: z.string().nullable(), error: z.string().optional() });
export type LlmStatus = z.infer<typeof llmStatus>;
export const terrainGrid = z.object({ crs: z.literal("EPSG:4326"), west: z.number(), south: z.number(), east: z.number(), north: z.number(),
  width: z.number().int().positive(), height: z.number().int().positive(), heights_m: z.array(z.number()), vertical_datum_id: z.string(),
  provenance: z.string(), min_m: z.number(), max_m: z.number(), note: z.string() })
  .refine(t => t.heights_m.length === t.width * t.height, "heights_m length must equal width*height");
export type TerrainGrid = z.infer<typeof terrainGrid>;
const featureCollection = z.object({ type: z.literal("FeatureCollection"), features: z.array(z.object({ type: z.literal("Feature"), geometry: z.unknown(), properties: z.record(z.unknown()) })) });

export interface IntelligenceClient {
  health(): Promise<boolean>;
  /** R6: LLM configuration status (no secrets). Optional so test stubs need not implement it. */
  llmStatus?(): Promise<LlmStatus>;
  /** R1/R2: synthetic display geography (deterministic; optional for test stubs). */
  terrain?(): Promise<TerrainGrid>;
  catchments?(): Promise<unknown>;
  scenarios(): Promise<v1.ScenarioDefinition[]>;
  registry(): Promise<v1.RegistryPayload>;
  run(request: v1.RunRequest): Promise<v1.SimulationResult>;
  inspectionCatalog(): Promise<v1.InspectionCatalog>;
  /** versionId: a Project Studio version (evidence graph); call on forBundle(...) so simulations use its bundle. */
  assess(request: z.infer<typeof v1.assessRequest>, versionId?: string): Promise<v1.AiAssessment>;
  forecast(request: v1.ForecastInput): Promise<v1.ForecastResult>;
  knowledgeCorpus(known: Record<string, string>): Promise<v1.KnowledgeCorpus>;
  embedQuery(text: string): Promise<{ model: string; vector: number[] }>;
  uploadChunks?(kind: string, filename: string, data: Buffer): Promise<{ model: string | null; truncated: boolean; chunks: { ordinal: number; text: string; embedding: number[] }[] }>;
  ask(request: z.infer<typeof v1.assistantAskInternal>): Promise<v1.CentralAnswer>;
  /** Project Studio (HG-PDS v1.0). Optional so older test stubs need not implement them. */
  pds?: PdsClient;
  /** Same client, with every engine/AI request scoped to a registered project bundle. */
  forBundle?(sha: string): IntelligenceClient;
}

export type PdsEntry = { path: string | null; source: string; format: string; records?: Record<string, unknown>[];
  document?: unknown; meta?: Record<string, unknown>; findings: PdsFinding[] };
export type PdsFinding = { layer: string; severity: "error" | "warning" | "info"; dataset: string | null; record: number | null;
  field: string | null; message: string; action: string | null };
export type PdsCompiled = { ready: boolean; findings: PdsFinding[]; required_assumptions: Record<string, unknown>[];
  summary: Record<string, unknown>; slots: Record<string, string>; bundle: Record<string, unknown> & { __bundle_sha256__: string } };
export interface PdsClient {
  catalogue(): Promise<Record<string, unknown>>;
  parse(filename: string, data: Buffer): Promise<{ entries: PdsEntry[] }>;
  compile(body: { project_code: string; version_label: string; datasets: Record<string, unknown>; approvals: Record<string, unknown> }): Promise<PdsCompiled>;
  registerBundle(bundle: Record<string, unknown>): Promise<{ bundle_sha256: string }>;
  package(kind: string): Promise<{ data: Buffer; contentType: string; disposition: string }>;
}

/** Upstream payload failed the shared contract (status -1): a service defect, never the caller's fault. */
function validated<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new UpstreamError(-1, { contract_violation: parsed.error.issues.slice(0, 20) });
  return parsed.data;
}

export function intelligenceClient(baseUrl: string, timeoutMs: number, fetchImpl: typeof fetch = fetch, scope?: string): IntelligenceClient {
  async function call(path: string, init?: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      const headers = { ...(init?.headers as Record<string, string> | undefined), ...(scope ? { "x-hydrogrid-bundle": scope } : {}) };
      response = await fetchImpl(new URL(path, baseUrl), { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new UpstreamError(0, (error as Error).message);
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new UpstreamError(response.status, body);
    return body;
  }
  const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const pds: PdsClient = {
    async catalogue() { return await call("/pds/catalogue") as Record<string, unknown>; },
    async parse(filename, data) {
      return await call(`/pds/parse?filename=${encodeURIComponent(filename)}`,
        { method: "POST", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(data) }) as { entries: PdsEntry[] };
    },
    async compile(body) { return await call("/pds/compile", json(body)) as PdsCompiled; },
    async registerBundle(bundle) {
      return await call("/pds/bundles", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(bundle) }) as { bundle_sha256: string };
    },
    async package(kind) {
      let response: Response;
      try {
        response = await fetchImpl(new URL(`/pds/packages/${encodeURIComponent(kind)}`, baseUrl), { signal: AbortSignal.timeout(timeoutMs) });
      } catch (error) { throw new UpstreamError(0, (error as Error).message); }
      if (!response.ok) throw new UpstreamError(response.status, await response.json().catch(() => null));
      return { data: Buffer.from(await response.arrayBuffer()), contentType: response.headers.get("content-type") ?? "application/octet-stream",
        disposition: response.headers.get("content-disposition") ?? "attachment" };
    },
  };
  return {
    pds,
    forBundle: (sha: string) => intelligenceClient(baseUrl, timeoutMs, fetchImpl, sha),
    async health() {
      try { await call("/health"); return true; } catch { return false; }
    },
    async terrain() {
      return validated(terrainGrid, await call("/geography/terrain"));
    },
    async catchments() {
      return validated(featureCollection, await call("/geography/catchments"));
    },
    async llmStatus() {
      return validated(llmStatus, await call("/assistant/status"));
    },
    async scenarios() {
      return validated(z.array(v1.scenarioDefinition), await call("/simulation/scenarios"));
    },
    async registry() {
      return validated(v1.registryPayload, await call("/registry"));
    },
    async run(request) {
      // Results are validated against the shared contract before anything is persisted.
      return validated(v1.simulationResult, await call("/simulation/runs?include_metrics=true&include_monitoring=true", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      }));
    },
    async inspectionCatalog() {
      return validated(v1.inspectionCatalog, await call("/inspection/catalog"));
    },
    async assess(request, versionId) {
      // Deterministic assistant; it reads evidence back from this API and never actuates anything.
      return validated(v1.aiAssessment, await call("/assistant/assess", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(versionId ? { ...request, version_id: versionId } : request),
      }));
    },
    async knowledgeCorpus(known) {
      // B4: allowlisted, secret-screened documents whose index key changed, with local embeddings.
      return validated(v1.knowledgeCorpus, await call("/knowledge/corpus", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ known }),
      }));
    },
    async uploadChunks(kind, filename, data) {
      return await call("/uploads/chunks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, filename, content_b64: data.toString("base64") }) }) as
        { model: string | null; truncated: boolean; chunks: { ordinal: number; text: string; embedding: number[] }[] };
    },
    async embedQuery(text) {
      const body = validated(v1.queryEmbedding, await call("/knowledge/embed", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ texts: [text] }),
      }));
      return { model: body.model, vector: body.vectors[0] };
    },
    async ask(request) {
      // B5-B7 central assistant: deterministic plan, bounded evidence, optional single LLM synthesis; never actuates.
      return validated(v1.centralAnswer, await call("/assistant/ask", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      }));
    },
    async forecast(request) {
      return validated(v1.forecastResult, await call("/forecasts", {
        method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(request),
      }));
    },
  };
}
