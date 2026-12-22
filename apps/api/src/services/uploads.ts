import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import type { ObjectStore } from "../storage.js";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export type UploadKind = "csv" | "json" | "geojson" | "pdf" | "png" | "jpeg";
const TYPES: Record<UploadKind, string> = { csv: "text/csv", json: "application/json", geojson: "application/geo+json",
  pdf: "application/pdf", png: "image/png", jpeg: "image/jpeg" };
const EXT: Record<string, UploadKind> = { csv: "csv", json: "json", geojson: "geojson", pdf: "pdf", png: "png", jpg: "jpeg", jpeg: "jpeg" };
export class UploadRejected extends Error {}

const startsWith = (b: Buffer, sig: number[]) => sig.every((v, i) => b[i] === v);
function text(b: Buffer): string {
  const s = new TextDecoder("utf-8", { fatal: true }).decode(b);  // throws on invalid UTF-8
  if (s.includes("\u0000")) throw new UploadRejected("Text file contains NUL bytes");
  return s.replace(/^\uFEFF/, "");
}

/** Validate by extension *and* content (signature or parse); return the kind and a small descriptive summary. */
export function inspectUpload(filename: string, data: Buffer): { kind: UploadKind; summary: Record<string, unknown> } {
  if (!/^[\w .()-]{1,200}$/.test(filename) || filename.startsWith(".")) throw new UploadRejected("Unsupported file name");
  const kind = EXT[filename.split(".").pop()!.toLowerCase()];
  if (!kind) throw new UploadRejected("Allowed types: CSV, JSON, GeoJSON, PDF, PNG, JPEG");
  if (!data.length) throw new UploadRejected("Empty file");
  if (data.length > MAX_UPLOAD_BYTES) throw new UploadRejected(`File exceeds ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
  try {
    switch (kind) {
      case "pdf": if (!startsWith(data, [0x25, 0x50, 0x44, 0x46, 0x2d])) throw new UploadRejected("Not a PDF file"); return { kind, summary: {} };
      case "png": if (!startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) throw new UploadRejected("Not a PNG image");
        return { kind, summary: { width: data.readUInt32BE(16), height: data.readUInt32BE(20) } };
      case "jpeg": if (!startsWith(data, [0xff, 0xd8, 0xff])) throw new UploadRejected("Not a JPEG image"); return { kind, summary: {} };
      case "csv": {
        const lines = text(data).split(/\r?\n/).filter(l => l.trim());
        if (!lines.length) throw new UploadRejected("CSV has no rows");
        const header = lines[0].split(",").map(h => h.trim().replace(/^"|"$/g, ""));
        return { kind, summary: { columns: header.slice(0, 50), column_count: header.length, data_rows: lines.length - 1 } };
      }
      case "json": case "geojson": {
        const doc = JSON.parse(text(data)) as unknown;
        if (kind === "geojson") {
          const g = doc as { type?: string; features?: unknown[] };
          if (!["FeatureCollection", "Feature", "Point", "LineString", "Polygon", "MultiPoint", "MultiLineString", "MultiPolygon", "GeometryCollection"].includes(g?.type ?? ""))
            throw new UploadRejected("Not a GeoJSON object");
          return { kind, summary: { type: g.type, features: Array.isArray(g.features) ? g.features.length : undefined } };
        }
        return { kind, summary: { top_level: Array.isArray(doc) ? "array" : typeof doc, entries: Array.isArray(doc) ? doc.length : doc && typeof doc === "object" ? Object.keys(doc).length : undefined } };
      }
    }
  } catch (e) {
    if (e instanceof UploadRejected) throw e;
    throw new UploadRejected(`Content does not parse as ${kind.toUpperCase()}`);
  }
}

export async function storeUpload(pool: pg.Pool, store: ObjectStore, filename: string, data: Buffer, user: string) {
  const { kind, summary } = inspectUpload(filename, data);
  const id = randomUUID(), sha256 = createHash("sha256").update(data).digest("hex"), key = `uploads/${id}`;
  await store.put(key, data, TYPES[kind]);
  const { rows } = await pool.query(
    `INSERT INTO uploads (upload_id, filename, kind, content_type, size_bytes, sha256, object_key, summary, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING upload_id, filename, kind, content_type, size_bytes, sha256, summary, provenance, uploaded_by, created_at`,
    [id, filename, kind, TYPES[kind], data.length, sha256, key, summary, user]);
  return rows[0];
}

type Chunker = (kind: string, filename: string, data: Buffer) => Promise<{ model: string | null; truncated: boolean; chunks: { ordinal: number; text: string; embedding: number[] }[] }>;

/** Index an uploaded text file for the separate upload search; failures leave the upload stored but unindexed. */
export async function indexUpload(pool: pg.Pool, chunker: Chunker | undefined, upload: { upload_id: string; kind: string; filename: string }, data: Buffer) {
  if (!chunker || !["csv", "json", "geojson", "pdf"].includes(upload.kind)) return { indexed_chunks: 0, reason: "not a text upload" };
  const out = await chunker(upload.kind, upload.filename, data);
  for (const c of out.chunks)
    await pool.query("INSERT INTO upload_chunks (upload_id, ordinal, body, embedding, embedding_model) VALUES ($1,$2,$3,$4::vector,$5)",
      [upload.upload_id, c.ordinal, c.text, `[${c.embedding.join(",")}]`, out.model]);
  return { indexed_chunks: out.chunks.length, truncated: out.truncated };
}

/** Hybrid search over uploaded chunks only (vector + keyword, reciprocal-rank fused). Results are unverified. */
const BUILTIN_PROJECT = "6f1c9d2e-0001-5000-8000-000000000001";

/** Hybrid search over one project's uploads (pre-0010 uploads have no project and belong to HG-001). */
export async function searchUploads(pool: pg.Pool, q: string, embedding: number[], model: string, k = 8, projectId = BUILTIN_PROJECT) {
  const { rows } = await pool.query(
    `WITH v AS (SELECT upload_id, ordinal, row_number() OVER (ORDER BY embedding <=> $1::vector) AS r FROM upload_chunks
                WHERE embedding_model = $3 AND upload_id IN (SELECT upload_id FROM uploads WHERE COALESCE(project_id, $5::uuid) = $5::uuid) ORDER BY embedding <=> $1::vector LIMIT 40),
          k AS (SELECT upload_id, ordinal, row_number() OVER (ORDER BY ts_rank_cd(tsv, plainto_tsquery('english', $2)) DESC) AS r
                FROM upload_chunks WHERE tsv @@ plainto_tsquery('english', $2)
                  AND upload_id IN (SELECT upload_id FROM uploads WHERE COALESCE(project_id, $5::uuid) = $5::uuid) LIMIT 40),
          f AS (SELECT coalesce(v.upload_id, k.upload_id) AS upload_id, coalesce(v.ordinal, k.ordinal) AS ordinal,
                  coalesce(1.0 / (60 + v.r), 0) + coalesce(1.0 / (60 + k.r), 0) AS score FROM v FULL JOIN k USING (upload_id, ordinal))
     SELECT f.upload_id, u.filename, u.kind, f.ordinal, c.body, f.score::float8 AS score, 'uploaded_unverified' AS provenance
       FROM f JOIN upload_chunks c USING (upload_id, ordinal) JOIN uploads u USING (upload_id)
      ORDER BY f.score DESC LIMIT $4`, [`[${embedding.join(",")}]`, q, model, k, projectId]);
  return rows;
}

export async function listUploads(pool: pg.Pool, projectId = BUILTIN_PROJECT) {
  const { rows } = await pool.query(`SELECT upload_id, filename, kind, content_type, size_bytes, sha256, summary, provenance, uploaded_by, created_at,
    (SELECT count(*)::int FROM upload_chunks c WHERE c.upload_id = u.upload_id) AS indexed_chunks
    FROM uploads u WHERE COALESCE(project_id, $1::uuid) = $1::uuid ORDER BY created_at DESC LIMIT 200`, [projectId]);
  return rows;
}

/** Delete metadata (chunks cascade) and the stored object. Returns false if the upload does not exist. */
export async function deleteUpload(pool: pg.Pool, store: ObjectStore, id: string): Promise<boolean> {
  const { rows } = await pool.query<{ object_key: string }>("DELETE FROM uploads WHERE upload_id = $1 RETURNING object_key", [id]);
  if (!rows[0]) return false;
  await store.remove?.(rows[0].object_key);
  return true;
}

/** Split one CSV line, honouring double-quoted fields with "" escapes. */
export function csvFields(line: string): string[] {
  const out: string[] = []; let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"') quoted = true; else if (ch === ",") { out.push(cur.trim()); cur = ""; } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/**
 * Numeric columns of an uploaded CSV for plotting (max 5000 rows). The first column is the row label (often a time).
 * A column is numeric if at least 80 % of its non-empty cells parse as finite numbers; others are listed as skipped.
 */
export function csvSeries(text: string, maxRows = 5000) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(l => l.trim());
  const header = csvFields(lines[0] ?? "");
  const rows = lines.slice(1, maxRows + 1).map(csvFields);
  const labels = rows.map(r => r[0] ?? "");
  const columns: Record<string, (number | null)[]> = {}, skipped: string[] = [];
  header.slice(1).forEach((name, j) => {
    const cells = rows.map(r => r[j + 1] ?? "");
    const nonEmpty = cells.filter(c => c !== "");
    const values = cells.map(c => (c === "" || !Number.isFinite(Number(c)) ? null : Number(c)));
    if (nonEmpty.length && values.filter(v => v !== null).length >= 0.8 * nonEmpty.length) columns[name || `column ${j + 2}`] = values;
    else skipped.push(name || `column ${j + 2}`);
  });
  return { label_column: header[0] ?? "", labels, columns, skipped, truncated: lines.length - 1 > maxRows };
}

export async function getUpload(pool: pg.Pool, id: string) {
  const { rows } = await pool.query("SELECT filename, content_type, object_key FROM uploads WHERE upload_id = $1", [id]);
  return rows[0] ?? null;
}
