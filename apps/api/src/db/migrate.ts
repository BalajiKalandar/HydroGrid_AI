import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type pg from "pg";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations/", import.meta.url));
const LOCK_ID = 7_760_429; // advisory lock: one migrator at a time across API replicas
const FILE = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export class MigrationError extends Error {}

/** SHA-256 of the migration text with line endings normalised (Windows checkouts use CRLF). */
export function migrationChecksum(sql: string): string {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
}

/**
 * Apply pending SQL migrations in order, each in its own transaction, recording version and checksum.
 * Refuses to run if an applied migration was edited or is missing from disk (no silent drift).
 */
export async function migrate(pool: pg.Pool, dir = MIGRATIONS_DIR): Promise<{ applied: number[]; current: number }> {
  const files = (await readdir(dir)).filter(f => FILE.test(f)).sort();
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version integer PRIMARY KEY, name text NOT NULL, checksum char(64) NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await client.query<{ version: number; checksum: string }>("SELECT version, checksum FROM schema_migrations");
    const applied = new Map(rows.map(r => [r.version, r.checksum]));
    const onDisk = new Set<number>();
    const newlyApplied: number[] = [];
    for (const file of files) {
      const [, versionText, name] = FILE.exec(file)!;
      const version = Number(versionText);
      if (onDisk.has(version)) throw new MigrationError(`Duplicate migration version ${version}`);
      onDisk.add(version);
      const sql = await readFile(`${dir}${file}`, "utf8");
      const checksum = migrationChecksum(sql);
      if (applied.has(version)) {
        if (applied.get(version) !== checksum) throw new MigrationError(`Applied migration ${file} was modified (checksum mismatch)`);
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [version, name, checksum]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new MigrationError(`Migration ${file} failed: ${(error as Error).message}`);
      }
      newlyApplied.push(version);
    }
    for (const version of applied.keys()) {
      if (!onDisk.has(version)) throw new MigrationError(`Database has migration ${version} that is not on disk`);
    }
    return { applied: newlyApplied, current: Math.max(0, ...onDisk) };
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => undefined);
    client.release();
  }
}
