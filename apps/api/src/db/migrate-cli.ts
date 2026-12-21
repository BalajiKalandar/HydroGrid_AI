import pg from "pg";
import { config as loadEnv } from "dotenv";
import { loadConfig } from "../config.js";
import { migrate } from "./migrate.js";

loadEnv({ path: "../../.env" });
const pool = new pg.Pool({ connectionString: loadConfig().DATABASE_URL });
try {
  const result = await migrate(pool);
  console.log(JSON.stringify(result));
} finally {
  await pool.end();
}
