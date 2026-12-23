import pg from "pg";
import pino from "pino";
import { config as loadEnv } from "dotenv";
import { createApp } from "./app.js";
import { intelligenceClient } from "./clients/intelligence.js";
import { loadConfig } from "./config.js";
import { migrate } from "./db/migrate.js";
import { mqttPublisher } from "./events.js";
import { minioStore } from "./storage.js";
import { ensureRegistry } from "./services/simulation.js";
import { startOutbox } from "./services/outbox.js";
import { startJobWorker } from "./services/jobs.js";
import { bootstrapOperator } from "./services/auth.js";
import { hydroflowClient } from "./services/hydroflow.js";

loadEnv({ path: "../../.env" });
const config = loadConfig();
const log = pino({ name: "hydrogrid-api" });
const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });
const deps = {
  pool, log,
  intelligence: intelligenceClient(config.INTELLIGENCE_URL, config.INTELLIGENCE_TIMEOUT_MS),
  events: mqttPublisher(config.MQTT_URL, config.MQTT_TIMEOUT_MS),
  objects: config.MINIO_ROOT_USER && config.MINIO_ROOT_PASSWORD
    ? minioStore({ endPoint: config.MINIO_ENDPOINT, port: config.MINIO_PORT, accessKey: config.MINIO_ROOT_USER,
      secretKey: config.MINIO_ROOT_PASSWORD, bucket: config.INSPECTION_BUCKET })
    : undefined,
  uploads: config.MINIO_ROOT_USER && config.MINIO_ROOT_PASSWORD
    ? minioStore({ endPoint: config.MINIO_ENDPOINT, port: config.MINIO_PORT, accessKey: config.MINIO_ROOT_USER,
      secretKey: config.MINIO_ROOT_PASSWORD, bucket: config.UPLOAD_BUCKET })
    : undefined,
  hydroflow: hydroflowClient(config.HYDROFLOW_URL),
  hydroflowObjects: config.MINIO_ROOT_USER && config.MINIO_ROOT_PASSWORD
    ? minioStore({ endPoint: config.MINIO_ENDPOINT, port: config.MINIO_PORT, accessKey: config.MINIO_ROOT_USER,
      secretKey: config.MINIO_ROOT_PASSWORD, bucket: config.HYDROFLOW_BUCKET })
    : undefined,
};

// Schema first: the API refuses to serve on a drifted or failed migration.
const migration = await migrate(pool);
log.info(migration, "database migrations current");
try {
  log.info(await ensureRegistry(deps), "registry checked");
} catch (error) {
  log.warn({ err: error }, "registry not loaded yet; POST /api/registry/sync once intelligence is available");
}

if (config.AUTH_REQUIRED) {
  const boot = await bootstrapOperator(pool, config.AUTH_BOOTSTRAP_USER, config.AUTH_BOOTSTRAP_PASSWORD);
  log.info({ bootstrap_operator: boot }, boot === "skipped" ? "authentication on but no users; set AUTH_BOOTSTRAP_USER/PASSWORD" : "authentication on");
}
const server = createApp(deps, { allowDemoReset: config.ALLOW_DEMO_RESET, corsOrigins: config.CORS_ORIGINS,
  auth: { required: config.AUTH_REQUIRED, secret: config.AUTH_SECRET } }).listen(config.API_PORT, config.API_HOST, () => log.info(`API on ${config.API_PORT}`));
const outbox = startOutbox(deps, { intervalMs: config.EVENT_RETRY_INTERVAL_MS });
const stopJobs = startJobWorker(deps);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => server.close(async () => {
    stopJobs();
    await outbox.stop();
    await deps.events.close().catch(() => undefined);
    await pool.end();
    process.exit(0);
  }));
}
