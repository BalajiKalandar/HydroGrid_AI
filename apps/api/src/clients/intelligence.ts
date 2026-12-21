import { z } from "zod";
import { v1 } from "@hydrogrid/contracts";

/** Non-2xx or unreachable intelligence service. `status` is the upstream HTTP status (0 = unreachable). */
export class UpstreamError extends Error {
  constructor(public status: number, public detail: unknown) {
    super(`Intelligence service error ${status}`);
  }
}

export interface IntelligenceClient {
  health(): Promise<boolean>;
  scenarios(): Promise<v1.ScenarioDefinition[]>;
  registry(): Promise<v1.RegistryPayload>;
  run(request: v1.RunRequest): Promise<v1.SimulationResult>;
}

/** Upstream payload failed the shared contract (status -1): a service defect, never the caller's fault. */
function validated<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new UpstreamError(-1, { contract_violation: parsed.error.issues.slice(0, 20) });
  return parsed.data;
}

export function intelligenceClient(baseUrl: string, timeoutMs: number, fetchImpl: typeof fetch = fetch): IntelligenceClient {
  async function call(path: string, init?: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(new URL(path, baseUrl), { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new UpstreamError(0, (error as Error).message);
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new UpstreamError(response.status, body);
    return body;
  }
  return {
    async health() {
      try { await call("/health"); return true; } catch { return false; }
    },
    async scenarios() {
      return validated(z.array(v1.scenarioDefinition), await call("/simulation/scenarios"));
    },
    async registry() {
      return validated(v1.registryPayload, await call("/registry"));
    },
    async run(request) {
      // Results are validated against the shared contract before anything is persisted.
      return validated(v1.simulationResult, await call("/simulation/runs?include_metrics=true", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      }));
    },
  };
}
