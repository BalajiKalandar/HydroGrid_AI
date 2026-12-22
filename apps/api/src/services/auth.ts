import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type pg from "pg";

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;
export type Role = "viewer" | "operator";
export type Principal = { username: string; role: Role };
export const TOKEN_TTL_S = 12 * 3600;
export const ROLES: Role[] = ["viewer", "operator"];

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}$${(await scrypt(password, salt, 64)).toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split("$");
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const actual = await scrypt(password, Buffer.from(salt, "hex"), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const b64 = (v: string | Buffer) => Buffer.from(v).toString("base64url");
const sign = (secret: string, body: string) => createHmac("sha256", secret).update(body).digest("base64url");

/** Stateless bearer token: base64url(JSON payload).HMAC-SHA256. Expires after TOKEN_TTL_S. */
export function issueToken(secret: string, p: Principal, now = Date.now()) {
  const exp = Math.floor(now / 1000) + TOKEN_TTL_S;
  const body = b64(JSON.stringify({ sub: p.username, role: p.role, exp }));
  return { token: `${body}.${sign(secret, body)}`, expires_at_utc: new Date(exp * 1000).toISOString() };
}

export function verifyToken(secret: string, token: string, now = Date.now()): Principal | null {
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = Buffer.from(sign(secret, body)), given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString()) as { sub: string; role: Role; exp: number };
    if (!ROLES.includes(p.role) || p.exp * 1000 <= now) return null;
    return { username: p.sub, role: p.role };
  } catch { return null; }
}

export async function login(pool: pg.Pool, username: string, password: string): Promise<Principal | null> {
  const { rows } = await pool.query<{ password_hash: string; role: Role }>("SELECT password_hash, role FROM api_users WHERE username = $1", [username]);
  // Always run one scrypt so unknown users take as long as wrong passwords.
  const ok = await verifyPassword(password, rows[0]?.password_hash ?? `${"0".repeat(32)}$${"0".repeat(128)}`);
  if (!rows[0] || !ok) return null;
  await pool.query("UPDATE api_users SET last_login_at = now() WHERE username = $1", [username]);
  return { username, role: rows[0].role };
}

export async function createUser(pool: pg.Pool, username: string, password: string, role: Role) {
  await pool.query("INSERT INTO api_users (username, password_hash, role) VALUES ($1, $2, $3)", [username, await hashPassword(password), role]);
}

export async function setRole(pool: pg.Pool, username: string, role: Role): Promise<boolean> {
  return ((await pool.query("UPDATE api_users SET role = $2 WHERE username = $1", [username, role])).rowCount ?? 0) > 0;
}

export async function deleteUser(pool: pg.Pool, username: string): Promise<boolean> {
  return ((await pool.query("DELETE FROM api_users WHERE username = $1", [username])).rowCount ?? 0) > 0;
}

export async function listUsers(pool: pg.Pool) {
  const { rows } = await pool.query("SELECT username, role, created_at, last_login_at FROM api_users ORDER BY username");
  return rows;
}

export async function changePassword(pool: pg.Pool, username: string, current: string, next: string): Promise<boolean> {
  if (!(await login(pool, username, current))) return false;
  await pool.query("UPDATE api_users SET password_hash = $2 WHERE username = $1", [username, await hashPassword(next)]);
  return true;
}

/** First start with auth on: create the operator account named by AUTH_BOOTSTRAP_USER if no user exists yet. */
export async function bootstrapOperator(pool: pg.Pool, username?: string, password?: string): Promise<"created" | "exists" | "skipped"> {
  const { rows } = await pool.query<{ n: string }>("SELECT count(*) AS n FROM api_users");
  if (Number(rows[0].n) > 0) return "exists";
  if (!username || !password) return "skipped";
  await createUser(pool, username, password, "operator");
  return "created";
}
