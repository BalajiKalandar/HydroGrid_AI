import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import type { Deps } from "./simulation.js";
import type { PdsEntry, PdsFinding } from "../clients/intelligence.js";
import { transaction } from "../db/sql.js";
import { syncRegistry } from "../repositories/registry.js";

/** Project Studio (HG-PDS v1.0): projects, draft workspace, validation, assumption approvals and immutable versions. */
export const BUILTIN_PROJECT = "6f1c9d2e-0001-5000-8000-000000000001";
export const BUILTIN_VERSION = "6f1c9d2e-0001-5000-8000-0000000000a1";
export const MAX_PROJECT_UPLOAD = 100 * 1024 * 1024;
export class ProjectError extends Error {
  constructor(public status: 400 | 403 | 404 | 409 | 422, message: string) { super(message); }
}

const sha = (v: unknown) => createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");
const json = (v: unknown) => JSON.stringify(v);

export type ProjectRow = { project_id: string; project_code: string; name: string; description: string; data_mode: string; source: string;
  builtin: boolean; status: string; location: unknown; created_by: string | null; created_at: string; updated_at: string; archived_at: string | null };

export async function listProjects(pool: pg.Pool, includeArchived = false) {
  const { rows } = await pool.query(
    `SELECT p.*, v.version_id AS latest_version_id, v.version_number AS latest_version, v.label AS latest_version_label,
            (SELECT count(*)::int FROM project_datasets d WHERE d.project_id = p.project_id) AS dataset_count,
            (SELECT row_to_json(r) FROM (SELECT simulation_run_id, scenario_id, dispatch_mode, created_at FROM simulation_runs s
               WHERE s.project_id = p.project_id ORDER BY created_at DESC LIMIT 1) r) AS latest_run,
            (SELECT row_to_json(x) FROM (SELECT ready, counts, created_at FROM validation_reports vr WHERE vr.project_id = p.project_id
               ORDER BY created_at DESC LIMIT 1) x) AS latest_validation
       FROM projects p
       LEFT JOIN LATERAL (SELECT * FROM project_versions pv WHERE pv.project_id = p.project_id ORDER BY version_number DESC LIMIT 1) v ON true
      WHERE ($1 OR p.archived_at IS NULL) ORDER BY p.builtin DESC, p.created_at`, [includeArchived]);
  return rows;
}

export async function getProject(pool: pg.Pool, projectId: string) {
  const p = await pool.query<ProjectRow>("SELECT * FROM projects WHERE project_id = $1", [projectId]);
  if (!p.rowCount) return null;
  const [versions, datasets, files, approvals, report] = await Promise.all([
    pool.query(`SELECT version_id, version_number, label, normalized_sha256, bundle_sha256, summary, created_by, created_at,
                       registry_dataset_version, (SELECT count(*)::int FROM simulation_runs s WHERE s.version_id = v.version_id) AS run_count
                  FROM project_versions v WHERE project_id = $1 ORDER BY version_number DESC`, [projectId]),
    pool.query(`SELECT path, file_id, source, format, row_count, sha256, findings, updated_at,
                       CASE WHEN format IN ('geojson','json') THEN NULL ELSE (content->'meta') - 'display_grid' END AS meta
                  FROM project_datasets WHERE project_id = $1 ORDER BY path`, [projectId]),
    pool.query(`SELECT file_id, filename, size_bytes, sha256, status, rejection, dataset_paths, uploaded_by, uploaded_at
                  FROM project_files WHERE project_id = $1 ORDER BY uploaded_at DESC LIMIT 200`, [projectId]),
    pool.query("SELECT parameter, value, unit, justification, approved_by, approved_at FROM assumption_approvals WHERE project_id = $1 ORDER BY parameter", [projectId]),
    pool.query(`SELECT report_id, ready, findings, required_assumptions, summary, counts, inputs_sha256, created_by, created_at
                  FROM validation_reports WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1`, [projectId]),
  ]);
  return { ...p.rows[0], versions: versions.rows, datasets: datasets.rows, files: files.rows, approvals: approvals.rows,
    latest_validation: report.rows[0] ?? null };
}

async function requireProject(pool: pg.Pool | pg.PoolClient, projectId: string, { editable = true } = {}) {
  const { rows } = await pool.query<ProjectRow>("SELECT * FROM projects WHERE project_id = $1", [projectId]);
  if (!rows.length) throw new ProjectError(404, "Project not found");
  if (editable && rows[0].builtin) throw new ProjectError(403, "The built-in HG-001 project is read-only; duplicate it to edit");
  if (editable && rows[0].archived_at) throw new ProjectError(409, "Project is archived");
  return rows[0];
}

async function nextCode(pool: pg.Pool) {
  const { rows } = await pool.query<{ project_code: string }>("SELECT project_code FROM projects WHERE project_code LIKE 'HG-%'");
  const used = new Set(rows.map(r => r.project_code));
  for (let i = 2; i < 1000; i++) { const c = `HG-${String(i).padStart(3, "0")}`; if (!used.has(c)) return c; }
  throw new ProjectError(409, "No free project code");
}

export async function createProject(pool: pg.Pool, body: { project_code?: string; name: string; description?: string; data_mode: string },
  user: string | null, authEnabled: boolean) {
  if (!authEnabled && body.data_mode !== "synthetic")
    throw new ProjectError(403, "Measured or mixed (potentially confidential) data needs authentication enabled; use data_mode = synthetic");
  const code = body.project_code ?? await nextCode(pool);
  const id = randomUUID();
  try {
    await pool.query(`INSERT INTO projects (project_id, project_code, name, description, data_mode, source, status, created_by)
                      VALUES ($1,$2,$3,$4,$5,'upload','draft',$6)`, [id, code, body.name, body.description ?? "", body.data_mode, user]);
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new ProjectError(409, `Project code ${code} already exists`);
    throw e;
  }
  return id;
}

/** Copy the draft workspace (datasets, files, approvals) into a new project. HG-001 is duplicated from its HG-PDS export. */
export async function duplicateProject(deps: Deps, projectId: string, body: { project_code?: string; name?: string }, user: string | null) {
  const src = await requireProject(deps.pool, projectId, { editable: false });
  const code = body.project_code ?? await nextCode(deps.pool);
  const id = await createProject(deps.pool, { project_code: code, name: body.name ?? `${src.name} (copy)`, description: `Duplicated from ${src.project_code}`,
    data_mode: src.data_mode }, user, true);
  await deps.pool.query("UPDATE projects SET source = 'duplicate', duplicated_from = $2 WHERE project_id = $1", [id, src.project_id]);
  if (src.builtin) {
    const pkg = await pds(deps).package("hg001");
    await ingestFile(deps, id, "HydroGrid_Project_Data_Kit_v1_HG-001.zip", pkg.data, user);
  } else {
    await transaction(deps.pool, async c => {
      await c.query(`INSERT INTO project_datasets (project_id, path, file_id, source, format, content, row_count, sha256, findings)
                     SELECT $2, path, file_id, source, format, content, row_count, sha256, findings FROM project_datasets WHERE project_id = $1`, [src.project_id, id]);
      await c.query(`INSERT INTO assumption_approvals (project_id, parameter, value, unit, justification, approved_by)
                     SELECT $2, parameter, value, unit, justification, $3 FROM assumption_approvals WHERE project_id = $1`, [src.project_id, id, user]);
      await c.query("UPDATE projects SET status = CASE WHEN EXISTS (SELECT 1 FROM project_datasets WHERE project_id = $1) THEN 'uploaded' ELSE 'draft' END WHERE project_id = $1", [id]);
    });
  }
  return id;
}

export async function archiveProject(pool: pg.Pool, projectId: string, archived: boolean) {
  const p = await requireProject(pool, projectId, { editable: false });
  if (p.builtin) throw new ProjectError(403, "The built-in HG-001 project cannot be archived");
  await pool.query("UPDATE projects SET archived_at = CASE WHEN $2 THEN now() ELSE NULL END, updated_at = now() WHERE project_id = $1", [projectId, archived]);
}

/**
 * Permanently delete an uploaded project and everything derived from it: runs (and their steps, metrics, observations),
 * comparisons, jobs, frozen versions and their registry rows, validation reports, approvals, datasets, files, knowledge
 * uploads and assistant conversations scoped to it, plus the stored original files. The built-in HG-001 is refused, and
 * so is a project with a queued or running job. Projects duplicated from it keep their own copies (the link is cleared).
 */
export async function deleteProject(deps: Deps, projectId: string) {
  const p = await requireProject(deps.pool, projectId, { editable: false });
  if (p.builtin) throw new ProjectError(403, "The built-in HG-001 project cannot be deleted");
  const keys: string[] = [];
  const counts = await transaction(deps.pool, async c => {
    await c.query("SELECT 1 FROM projects WHERE project_id = $1 FOR UPDATE", [projectId]);
    const active = await c.query("SELECT 1 FROM simulation_jobs WHERE project_id = $1 AND status IN ('queued', 'running') LIMIT 1", [projectId]);
    if (active.rowCount) throw new ProjectError(409, "This project has a queued or running job; cancel it first");
    await c.query("SET LOCAL hydrogrid.project_delete = 'on'");
    const n = async (sql: string) => (await c.query(sql, [projectId])).rowCount ?? 0;
    keys.push(...(await c.query<{ object_key: string }>(
      `SELECT object_key FROM project_files WHERE project_id = $1 UNION SELECT object_key FROM uploads WHERE project_id = $1`, [projectId])).rows.map(r => r.object_key));
    const versions = (await c.query<{ registry_dataset_version: string | null }>(
      "SELECT registry_dataset_version FROM project_versions WHERE project_id = $1", [projectId])).rows.map(r => r.registry_dataset_version).filter(Boolean);
    const out = {
      comparisons: await n(`DELETE FROM comparisons WHERE project_id = $1 OR comparison_id IN (SELECT comparison_id FROM comparison_runs
                              WHERE simulation_run_id IN (SELECT simulation_run_id FROM simulation_runs WHERE project_id = $1))`),
      runs: await n("DELETE FROM simulation_runs WHERE project_id = $1"),
      jobs: await n("DELETE FROM simulation_jobs WHERE project_id = $1"),
      registry_assets: 0,
      versions: 0,
      approvals: 0, datasets: 0, reports: 0, files: 0, uploads: 0, conversations: 0,
    };
    if (versions.length) {
      const assets = `SELECT asset_id FROM registry_assets WHERE dataset_version = ANY($1)`;
      await c.query(`DELETE FROM sensors WHERE station_asset_id IN (${assets}) OR monitored_asset_id IN (${assets})`, [versions]);
      await c.query(`DELETE FROM asset_connections WHERE source_asset_id IN (${assets}) OR target_asset_id IN (${assets})`, [versions]);
      out.registry_assets = (await c.query("DELETE FROM registry_assets WHERE dataset_version = ANY($1)", [versions])).rowCount ?? 0;
    }
    out.versions = await n("DELETE FROM project_versions WHERE project_id = $1");
    if (versions.length) await c.query("DELETE FROM registry_versions WHERE dataset_version = ANY($1)", [versions]);
    out.approvals = await n("DELETE FROM assumption_approvals WHERE project_id = $1");
    out.datasets = await n("DELETE FROM project_datasets WHERE project_id = $1");
    out.reports = await n("DELETE FROM validation_reports WHERE project_id = $1");
    out.files = await n("DELETE FROM project_files WHERE project_id = $1");
    out.uploads = await n("DELETE FROM uploads WHERE project_id = $1");
    out.conversations = await n("DELETE FROM assistant_conversations WHERE project_id = $1");
    await n("UPDATE projects SET duplicated_from = NULL WHERE duplicated_from = $1");
    await n("DELETE FROM projects WHERE project_id = $1");
    return out;
  });
  // Stored originals go after the commit; a failed object removal leaves an unreferenced object, never a dangling row.
  const store = deps.uploads;
  if (store) {
    await store.removeAll(`projects/${projectId}/`).catch(err => deps.log.warn({ err }, "project object cleanup failed"));
    for (const k of keys.filter(k => !k.startsWith(`projects/${projectId}/`)))
      await (store.remove ? store.remove(k) : store.removeAll(k)).catch(err => deps.log.warn({ err }, "upload object cleanup failed"));
  }
  return { project_code: p.project_code, deleted: counts };
}

function pds(deps: Deps) {
  if (!deps.intelligence.pds) throw new ProjectError(422, "Project Studio is not available in this intelligence build");
  return deps.intelligence.pds;
}

/**
 * Store the original (hash recorded), parse it (L1–L4) and replace the matching draft datasets.
 * A file that supplies the same dataset twice (e.g. a CSV and an XLSX sheet in one ZIP) is a conflict: neither is applied.
 */
export async function ingestFile(deps: Deps, projectId: string, filename: string, data: Buffer, user: string | null) {
  await requireProject(deps.pool, projectId);
  const name = filename.split(/[\\/]/).pop() ?? "";
  if (!/^[\w .()-]{1,200}$/.test(name) || name.startsWith(".")) throw new ProjectError(422, "Unsupported file name");
  if (!data.length) throw new ProjectError(422, "Empty file");
  if (data.length > MAX_PROJECT_UPLOAD) throw new ProjectError(422, "File exceeds 100 MB");
  const fileId = randomUUID(), digest = sha(data), key = `projects/${projectId}/files/${fileId}`;
  if (deps.uploads) await deps.uploads.put(key, data, "application/octet-stream");
  let entries: PdsEntry[];
  try {
    entries = (await pds(deps).parse(name, data)).entries;
  } catch (e) {
    const detail = (e as { detail?: { detail?: { rejected?: string } } }).detail?.detail?.rejected;
    if (!detail) throw e;
    await deps.pool.query(`INSERT INTO project_files (file_id, project_id, filename, size_bytes, sha256, object_key, status, rejection, uploaded_by)
                           VALUES ($1,$2,$3,$4,$5,$6,'rejected',$7,$8)`, [fileId, projectId, name, data.length, digest, key, detail, user]);
    return { file_id: fileId, status: "rejected", rejection: detail, datasets: [] as unknown[] };
  }
  const byPath = new Map<string, PdsEntry[]>();
  for (const e of entries) if (e.path) byPath.set(e.path, [...(byPath.get(e.path) ?? []), e]);
  const applied: { path: string; source: string; rows: number | null; errors: number; warnings: number; status: string }[] = [];
  const unmatched = entries.filter(e => !e.path).map(e => ({ source: e.source, findings: e.findings }));
  await transaction(deps.pool, async c => {
    await c.query(`INSERT INTO project_files (file_id, project_id, filename, size_bytes, sha256, object_key, status, dataset_paths, uploaded_by)
                   VALUES ($1,$2,$3,$4,$5,$6,'accepted',$7,$8)`, [fileId, projectId, name, data.length, digest, key, [...byPath.keys()], user]);
    for (const [path, list] of byPath) {
      if (list.length > 1) {
        applied.push({ path, source: list.map(l => l.source).join(" + "), rows: null, errors: 1, warnings: 0, status: "conflict" });
        continue;
      }
      const e = list[0];
      if (e.format === "rejected") {
        applied.push({ path, source: e.source, rows: null, errors: e.findings.length, warnings: 0, status: "rejected" });
        continue;
      }
      const content = e.document !== undefined ? { document: e.document }
        : e.records !== undefined && !e.meta ? { records: e.records } : { meta: e.meta ?? {} };
      const rows = "records" in content ? (content.records as unknown[]).length : null;
      await c.query(
        `INSERT INTO project_datasets (project_id, path, file_id, source, format, content, row_count, sha256, findings, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now())
         ON CONFLICT (project_id, path) DO UPDATE SET file_id = EXCLUDED.file_id, source = EXCLUDED.source, format = EXCLUDED.format,
           content = EXCLUDED.content, row_count = EXCLUDED.row_count, sha256 = EXCLUDED.sha256, findings = EXCLUDED.findings, updated_at = now()`,
        [projectId, path, fileId, e.source, e.format, json(content), rows, sha(content), json(e.findings)]);
      applied.push({ path, source: e.source, rows, errors: e.findings.filter(f => f.severity === "error").length,
        warnings: e.findings.filter(f => f.severity === "warning").length, status: "applied" });
    }
    const conflicts = applied.filter(a => a.status === "conflict").length;
    await c.query("UPDATE project_files SET status = $2 WHERE file_id = $1", [fileId, conflicts || unmatched.length ? "partial" : "accepted"]);
    await c.query("UPDATE projects SET status = CASE WHEN status IN ('draft','validated','twin_ready','review_required') THEN 'uploaded' ELSE status END, updated_at = now() WHERE project_id = $1", [projectId]);
  });
  // Documents and images inside the kit: project-scoped knowledge (untrusted; never overrides validated parameters).
  const docs = entries.filter(e => e.path && /^0[67]_/.test(e.path) && e.format !== "rejected" && (e as { content_b64?: string }).content_b64);
  const indexed = deps.uploads ? await indexProjectDocuments(deps, projectId, docs as (PdsEntry & { content_b64: string })[], user).catch(err => {
    deps.log.warn({ err, projectId }, "project documents stored but not indexed");
    return 0;
  }) : 0;
  const partial = unmatched.length > 0 || (applied as { status: string }[]).some(a => a.status === "conflict");
  return { file_id: fileId, status: partial ? "partial" : "accepted", datasets: applied, unmatched, documents_indexed: indexed };
}

async function indexProjectDocuments(deps: Deps, projectId: string, docs: (PdsEntry & { content_b64: string })[], user: string | null) {
  const { storeUpload, indexUpload } = await import("./uploads.js");
  let n = 0;
  for (const d of docs) {
    const base = (d.path ?? d.source).split("/").pop()!.replace(/[^\w .()-]/g, "_").slice(0, 180);
    if (!/\.(pdf|md|txt|png|jpe?g|csv|json)$/i.test(base)) continue;
    const data = Buffer.from(d.content_b64, "base64");
    const name = base.replace(/\.md$/i, ".txt");
    try {
      const stored = await storeUpload(deps.pool, deps.uploads!, name, data, user ?? "project-studio");
      await deps.pool.query("UPDATE uploads SET project_id = $2 WHERE upload_id = $1", [stored.upload_id, projectId]);
      await indexUpload(deps.pool, deps.intelligence.uploadChunks?.bind(deps.intelligence), stored, data);
      n++;
    } catch (err) {
      deps.log.warn({ err, file: base }, "project document skipped");
    }
  }
  return n;
}

export async function deleteDataset(pool: pg.Pool, projectId: string, path: string) {
  await requireProject(pool, projectId);
  const r = await pool.query("DELETE FROM project_datasets WHERE project_id = $1 AND path = $2", [projectId, path]);
  if (!r.rowCount) throw new ProjectError(404, "Dataset not found");
  await pool.query("UPDATE projects SET status = 'uploaded', updated_at = now() WHERE project_id = $1", [projectId]);
}

export async function datasetPreview(pool: pg.Pool, projectId: string, path: string, limit = 50) {
  const { rows } = await pool.query(
    `SELECT path, source, format, row_count, findings, updated_at,
            CASE WHEN content ? 'records' THEN jsonb_path_query_array(content->'records', ('$[0 to ' || ($3::int - 1) || ']')::jsonpath)
                 ELSE content END AS preview
       FROM project_datasets WHERE project_id = $1 AND path = $2`, [projectId, path, limit]);
  return rows[0] ?? null;
}

async function draftInputs(pool: pg.Pool | pg.PoolClient, projectId: string) {
  const { rows } = await pool.query<{ path: string; content: Record<string, unknown>; sha256: string; findings: PdsFinding[] }>(
    "SELECT path, content, sha256, findings FROM project_datasets WHERE project_id = $1 ORDER BY path", [projectId]);
  const approvals = await pool.query<{ parameter: string; value: unknown }>("SELECT parameter, value FROM assumption_approvals WHERE project_id = $1", [projectId]);
  const datasets = Object.fromEntries(rows.map(r => [r.path, r.content]));
  const approved = Object.fromEntries(approvals.rows.map(a => [a.parameter, a.value]));
  const hashes = Object.fromEntries(rows.map(r => [r.path, r.sha256]));
  return { datasets, approved, hashes, parseFindings: rows.flatMap(r => r.findings), inputsSha: sha({ hashes, approved }) };
}

const LAYERS = ["L1", "L2", "L3", "L4", "L5", "L6"];
function countFindings(findings: PdsFinding[]) {
  return Object.fromEntries(LAYERS.map(l => [l, {
    errors: findings.filter(f => f.layer === l && f.severity === "error").length,
    warnings: findings.filter(f => f.layer === l && f.severity === "warning").length,
  }]));
}

/** Run all six validation layers over the current draft (with approved assumptions) and store the report. */
export async function validateProject(deps: Deps, projectId: string, user: string | null) {
  const project = await requireProject(deps.pool, projectId);
  await deps.pool.query("UPDATE projects SET status = 'validating', updated_at = now() WHERE project_id = $1", [projectId]);
  try {
    const inputs = await draftInputs(deps.pool, projectId);
    if (!Object.keys(inputs.datasets).length) throw new ProjectError(422, "Upload datasets before validating");
    const compiled = await pds(deps).compile({ project_code: project.project_code, version_label: "draft", datasets: inputs.datasets, approvals: inputs.approved });
    const findings = [...inputs.parseFindings, ...compiled.findings];
    const ready = compiled.ready && !inputs.parseFindings.some(f => f.severity === "error");
    const reportId = randomUUID();
    await deps.pool.query(
      `INSERT INTO validation_reports (report_id, project_id, inputs_sha256, ready, findings, required_assumptions, summary, counts, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [reportId, projectId, inputs.inputsSha, ready, json(findings), json(compiled.required_assumptions), json(compiled.summary), json(countFindings(findings)), user]);
    await deps.pool.query("UPDATE projects SET status = $2, updated_at = now() WHERE project_id = $1", [projectId, ready ? "validated" : "review_required"]);
    return { report_id: reportId, ready, findings, required_assumptions: compiled.required_assumptions, summary: compiled.summary, counts: countFindings(findings) };
  } catch (e) {
    await deps.pool.query("UPDATE projects SET status = 'review_required', updated_at = now() WHERE project_id = $1", [projectId]);
    throw e;
  }
}

export async function approveAssumptions(pool: pg.Pool, projectId: string,
  items: { parameter: string; value: unknown; unit?: string | null; justification: string }[], user: string | null) {
  await requireProject(pool, projectId);
  await transaction(pool, async c => {
    for (const a of items) {
      await c.query(`INSERT INTO assumption_approvals (project_id, parameter, value, unit, justification, approved_by, approved_at)
                     VALUES ($1,$2,$3,$4,$5,$6, now())
                     ON CONFLICT (project_id, parameter) DO UPDATE SET value = EXCLUDED.value, unit = EXCLUDED.unit,
                       justification = EXCLUDED.justification, approved_by = EXCLUDED.approved_by, approved_at = now()`,
        [projectId, a.parameter, json(a.value), a.unit ?? null, a.justification, user]);
    }
    await c.query("UPDATE projects SET status = 'uploaded', updated_at = now() WHERE project_id = $1 AND status IN ('validated','review_required','twin_ready')", [projectId]);
  });
}

export async function revokeAssumption(pool: pg.Pool, projectId: string, parameter: string) {
  await requireProject(pool, projectId);
  await pool.query("DELETE FROM assumption_approvals WHERE project_id = $1 AND parameter = $2", [projectId, parameter]);
}

/** Freeze the validated draft as an immutable version: recompile with the version label, persist the bundle and its registry. */
export async function freezeVersion(deps: Deps, projectId: string, label: string | undefined, user: string | null) {
  const project = await requireProject(deps.pool, projectId);
  const inputs = await draftInputs(deps.pool, projectId);
  if (inputs.parseFindings.some(f => f.severity === "error")) throw new ProjectError(409, "Blocking file errors remain; fix them and validate again");
  const { rows } = await deps.pool.query<{ n: number }>("SELECT coalesce(max(version_number), 0)::int + 1 AS n FROM project_versions WHERE project_id = $1", [projectId]);
  const n = rows[0].n;
  const compiled = await pds(deps).compile({ project_code: project.project_code, version_label: `v${n}`, datasets: inputs.datasets, approvals: inputs.approved });
  if (!compiled.ready) throw new ProjectError(409, `Not ready: ${compiled.findings.filter(f => f.severity === "error").length} blocking findings, ` +
    `${compiled.required_assumptions.length} assumptions awaiting approval`);
  const report = await deps.pool.query<{ report_id: string }>(
    "SELECT report_id FROM validation_reports WHERE project_id = $1 AND inputs_sha256 = $2 AND ready ORDER BY created_at DESC LIMIT 1", [projectId, inputs.inputsSha]);
  if (!report.rowCount) throw new ProjectError(409, "Validate the current draft before freezing it (the inputs changed since the last successful validation)");
  const versionId = randomUUID();
  const bundle = compiled.bundle;
  const registry = bundle["registry.json"] as { assets: { case_id: string; asset_code: string; asset_id: string }[]; connections: unknown[]; sensors: unknown[] } | undefined;
  if (!registry) throw new ProjectError(422, "Compiled bundle has no registry");
  const caseKey = `${project.project_code}/v${n}`;
  const registryVersion = `${project.project_code}-v${n}-assets`;
  const crs = ((bundle["geography.json"] as { horizontal_crs?: string })?.horizontal_crs ?? "EPSG:32643").replace("EPSG:", "");
  // Registry first: a version row is immutable, so it must never exist without its assets.
  await syncRegistry(deps.pool, {
    dataset_version: registryVersion, identity_sha256: sha(registry.assets.map(a => [a.asset_id, a.asset_code]).sort()), accepted: true,
    assets: registry.assets.map(a => ({ ...a, case_id: caseKey, dataset_version: registryVersion })), connections: registry.connections, sensors: registry.sensors,
  } as never, { srid: Number(crs) || 32643 });
  await deps.pool.query(
    `INSERT INTO project_versions (version_id, project_id, version_number, label, normalized_sha256, bundle, bundle_sha256, approvals,
       report_id, dataset_hashes, summary, registry_dataset_version, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [versionId, projectId, n, label ?? `v${n}`, inputs.inputsSha, json(bundle), bundle.__bundle_sha256__, json(inputs.approved),
      report.rows[0].report_id, json(inputs.hashes), json(compiled.summary), registryVersion, user]);
  await deps.pool.query("UPDATE projects SET status = 'twin_ready', updated_at = now() WHERE project_id = $1", [projectId]);
  return { version_id: versionId, version_number: n, bundle_sha256: bundle.__bundle_sha256__, summary: compiled.summary };
}

export async function getVersion(pool: pg.Pool, versionId: string) {
  const { rows } = await pool.query(
    `SELECT v.*, p.project_code, p.builtin FROM project_versions v JOIN projects p USING (project_id) WHERE v.version_id = $1`, [versionId]);
  return rows[0] ?? null;
}

/** Registry case key for a version: the built-in HG-001 registry, or "<code>/v<n>". */
export function versionCase(v: { builtin: boolean; project_code: string; version_number: number }) {
  return v.builtin ? "HG-001" : `${v.project_code}/v${v.version_number}`;
}

/** Scenario templates for a version (from its bundle; HG-001 from the engine). */
export async function versionScenarios(deps: Deps, versionId: string) {
  const v = await getVersion(deps.pool, versionId);
  if (!v) throw new ProjectError(404, "Version not found");
  if (!v.bundle) return deps.intelligence.scenarios();
  return (v.bundle["config/scenarios.json"] as { scenarios: unknown[] }).scenarios;
}

/** Make sure the intelligence service holds this version's bundle; return a client scoped to it. */
export async function scopedIntelligence(deps: Deps, versionId: string) {
  const v = await getVersion(deps.pool, versionId);
  if (!v) throw new ProjectError(404, "Version not found");
  if (!v.bundle) return { client: deps.intelligence, version: v };
  if (!deps.intelligence.pds || !deps.intelligence.forBundle) throw new ProjectError(422, "Project runs need Project Studio support in intelligence");
  await deps.intelligence.pds.registerBundle(v.bundle);
  return { client: deps.intelligence.forBundle(v.bundle_sha256), version: v };
}

/** Engine slot code → the project's own asset ID (for display); empty for HG-001 (codes are the IDs). */
export function sourceIds(v: { bundle: Record<string, unknown> | null }) {
  return ((v.bundle?.["registry.json"] as { source_ids?: Record<string, string> } | undefined)?.source_ids) ?? {};
}
