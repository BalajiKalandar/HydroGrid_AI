import { createHash } from "node:crypto";
import type pg from "pg";
import type { v1 } from "@hydrogrid/contracts";
import type { ObjectStore } from "../storage.js";
import { insertRows, transaction } from "../db/sql.js";

export class IntegrityError extends Error {}

/**
 * Upload every image to object storage after verifying its checksum, then record metadata, ground-truth
 * annotation and analyzer output in one transaction. Idempotent: image IDs and bytes are deterministic.
 */
export async function syncInspection(pool: pg.Pool, store: ObjectStore, catalog: v1.InspectionCatalog) {
  const prepared = catalog.images.map(item => {
    const bytes = Buffer.from(item.png_base64, "base64");
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== item.image.checksum_sha256) throw new IntegrityError(`Checksum mismatch for image ${item.image.image_id}`);
    return { item, bytes, key: `images/${item.image.image_id}.png` };
  });
  for (const p of prepared) await store.put(p.key, p.bytes, p.item.image.media_type);
  const inserted = await transaction(pool, async client => {
    const before = Number((await client.query("SELECT count(*) AS n FROM inspection_images")).rows[0].n);
    await insertRows(client, "inspection_images",
      ["image_id", "asset_id", "image_type", "timestamp_utc", "object_uri", "checksum_sha256", "provenance", "metadata", "annotation", "analysis"],
      prepared.map(({ item, key }) => [item.image.image_id, item.image.asset_id, item.image.image_type, item.image.timestamp_utc,
        `s3://${store.bucket}/${key}`, item.image.checksum_sha256, item.image.provenance, JSON.stringify(item.image),
        JSON.stringify(item.annotation), JSON.stringify(item.analysis)]),
      { suffix: "ON CONFLICT (image_id) DO NOTHING" });
    return Number((await client.query("SELECT count(*) AS n FROM inspection_images")).rows[0].n) - before;
  });
  return { images: prepared.length, inserted, bucket: store.bucket };
}

export async function listInspection(pool: pg.Pool, filter: { asset_code?: string; phase?: number }) {
  const { rows } = await pool.query(
    `SELECT i.metadata, i.annotation, i.analysis, i.object_uri, a.asset_code, a.phase_id
       FROM inspection_images i JOIN registry_assets a USING (asset_id)
      WHERE ($1::text IS NULL OR a.asset_code = $1) AND ($2::smallint IS NULL OR a.phase_id = $2)
      ORDER BY a.asset_code, i.metadata->>'image_type', i.image_id`, [filter.asset_code ?? null, filter.phase ?? null]);
  return rows.map(r => ({ ...r.metadata, phase_id: r.phase_id, object_uri: r.object_uri, annotation: r.annotation, analysis: r.analysis,
    content_url: `/api/inspection/images/${r.metadata.image_id}/content` }));
}

export async function imageObjectKey(pool: pg.Pool, imageId: string): Promise<string | null> {
  const { rows } = await pool.query("SELECT object_uri FROM inspection_images WHERE image_id = $1", [imageId]);
  return rows[0] ? (rows[0].object_uri as string).replace(/^s3:\/\/[^/]+\//, "") : null;
}

/** Analyzer agreement with procedural ground truth (consistency check, not an accuracy claim). */
export async function inspectionEvaluation(pool: pg.Pool) {
  const { rows } = await pool.query("SELECT annotation->>'defect_class' AS truth, analysis->>'predicted_class' AS predicted FROM inspection_images");
  const confusion: Record<string, number> = {};
  for (const r of rows) confusion[`${r.truth}->${r.predicted}`] = (confusion[`${r.truth}->${r.predicted}`] ?? 0) + 1;
  return { images: rows.length, agreement: rows.length ? rows.filter(r => r.truth === r.predicted).length / rows.length : null, confusion,
    note: "Rule-based analyzer on synthetic images; thresholds were set on these same images, so this is a consistency check, not an accuracy claim." };
}

export async function registryGraph(pool: pg.Pool, caseId = "HG-001") {
  const [assets, connections] = await Promise.all([
    pool.query("SELECT asset_id, asset_code, phase_id, asset_type, name, design_parameters->>'source_asset_id' AS source_asset_id FROM registry_assets WHERE case_id = $1 ORDER BY asset_code", [caseId]),
    pool.query(`SELECT c.source_asset_id, c.target_asset_id, c.connection_type FROM asset_connections c
                  JOIN registry_assets a ON a.asset_id = c.source_asset_id WHERE a.case_id = $1 ORDER BY connection_id`, [caseId]),
  ]);
  return { assets: assets.rows, connections: connections.rows };
}

export async function persistAssessment(pool: pg.Pool, assessment: v1.AiAssessment) {
  await pool.query(
    `INSERT INTO ai_assessments (assessment_id, simulation_run_id, question, step_index, confidence_level, llm_used, record)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (assessment_id) DO UPDATE SET record = EXCLUDED.record, confidence_level = EXCLUDED.confidence_level, created_at = now()`,
    [assessment.assessment_id, assessment.simulation_run_id, assessment.question, assessment.step_index, assessment.confidence_level,
      assessment.llm_used, JSON.stringify(assessment)]);
}

export async function listAssessments(pool: pg.Pool, runId: string) {
  const { rows } = await pool.query("SELECT record FROM ai_assessments WHERE simulation_run_id = $1 ORDER BY created_at DESC LIMIT 50", [runId]);
  return rows.map(r => r.record);
}
