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

export async function listUploads(pool: pg.Pool) {
  const { rows } = await pool.query(`SELECT upload_id, filename, kind, content_type, size_bytes, sha256, summary, provenance, uploaded_by, created_at
    FROM uploads ORDER BY created_at DESC LIMIT 200`);
  return rows;
}

export async function getUpload(pool: pg.Pool, id: string) {
  const { rows } = await pool.query("SELECT filename, content_type, object_key FROM uploads WHERE upload_id = $1", [id]);
  return rows[0] ?? null;
}
