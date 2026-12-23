import { z } from "zod";

/** Compose passes unset variables as empty strings; treat them as absent. */
const blank = (v: unknown) => (v === "" ? undefined : v);

const env = z.object({
  API_HOST: z.string().default("127.0.0.1"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z.string().url(),
  INTELLIGENCE_URL: z.string().url().default("http://localhost:8000"),
  MQTT_URL: z.string().url().default("mqtt://localhost:1883"),
  // Optional HydroFlow CFD worker (compose profile "hydroflow"). Absent or unreachable: reference pack only.
  HYDROFLOW_URL: z.preprocess(blank, z.string().url().optional()),
  HYDROFLOW_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,62}$/).default("hydrogrid-hydroflow"),
  INTELLIGENCE_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  MQTT_TIMEOUT_MS: z.coerce.number().int().positive().default(3_000),
  // Inspection imagery object store (MinIO). Local development uses the MinIO root account.
  MINIO_ENDPOINT: z.string().default("localhost"),
  MINIO_PORT: z.coerce.number().int().positive().default(9000),
  MINIO_ROOT_USER: z.string().optional(),
  MINIO_ROOT_PASSWORD: z.string().optional(),
  INSPECTION_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,62}$/).default("hydrogrid-inspection"),
  UPLOAD_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,62}$/).default("hydrogrid-uploads"),
  // Browser origins allowed to call the API (comma-separated).
  CORS_ORIGINS: z.string().default("http://localhost:5173,http://127.0.0.1:5173").transform(v => v.split(",").map(s => s.trim()).filter(Boolean)),
  // Destructive demo reset (deletes persisted simulation runs) is opt-in; local Compose enables it.
  ALLOW_DEMO_RESET: z.enum(["true", "false"]).default("false").transform(v => v === "true"),
  // Outbox retry of unpublished run events (ms between passes; 0 disables). Backs off up to 10 min while MQTT is down.
  EVENT_RETRY_INTERVAL_MS: z.coerce.number().int().min(0).default(30_000),
  // Authentication. When true every API route except health, readiness and login needs a bearer token; writes need
  // the operator role. AUTH_SECRET signs tokens (>= 32 chars). The bootstrap operator is created only if no user exists.
  AUTH_REQUIRED: z.enum(["true", "false"]).default("false").transform(v => v === "true"),
  AUTH_SECRET: z.preprocess(blank, z.string().min(32).optional()),
  AUTH_BOOTSTRAP_USER: z.preprocess(blank, z.string().regex(/^[a-z0-9_.-]{3,32}$/).optional()),
  AUTH_BOOTSTRAP_PASSWORD: z.preprocess(blank, z.string().min(12).optional()),
}).refine(v => !v.AUTH_REQUIRED || v.AUTH_SECRET, { message: "AUTH_REQUIRED=true needs AUTH_SECRET (at least 32 characters)", path: ["AUTH_SECRET"] });

export type ApiConfig = z.infer<typeof env>;

export function loadConfig(source: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = env.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid API configuration: ${parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}
