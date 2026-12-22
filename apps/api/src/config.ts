import { z } from "zod";

const env = z.object({
  API_HOST: z.string().default("127.0.0.1"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z.string().url(),
  INTELLIGENCE_URL: z.string().url().default("http://localhost:8000"),
  MQTT_URL: z.string().url().default("mqtt://localhost:1883"),
  INTELLIGENCE_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  MQTT_TIMEOUT_MS: z.coerce.number().int().positive().default(3_000),
  // Inspection imagery object store (MinIO). Local development uses the MinIO root account.
  MINIO_ENDPOINT: z.string().default("localhost"),
  MINIO_PORT: z.coerce.number().int().positive().default(9000),
  MINIO_ROOT_USER: z.string().optional(),
  MINIO_ROOT_PASSWORD: z.string().optional(),
  INSPECTION_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,62}$/).default("hydrogrid-inspection"),
  // Destructive demo reset (deletes persisted simulation runs) is opt-in; local Compose enables it.
  ALLOW_DEMO_RESET: z.enum(["true", "false"]).default("false").transform(v => v === "true"),
});

export type ApiConfig = z.infer<typeof env>;

export function loadConfig(source: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = env.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid API configuration: ${parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}
