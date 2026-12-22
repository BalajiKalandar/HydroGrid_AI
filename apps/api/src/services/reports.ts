import type pg from "pg";

/**
 * Project version report (feature E): data provenance, approved assumptions, validation outcome and run KPIs
 * for one frozen version. Everything is read from stored rows (no recomputation); run values are simulated.
 * Formats: JSON, CSV (one row per run) and a self-contained printable HTML page (browser Print → PDF).
 */

const KPI_COLUMNS: [string, string, number][] = [
  // [kpi key, column label, divisor]
  ["hydro_generation_wh", "hydro_generation_mwh", 1e6],
  ["solar_generation_wh", "solar_generation_mwh", 1e6],
  ["import_wh", "grid_import_mwh", 1e6],
  ["export_wh", "grid_export_mwh", 1e6],
  ["return_pump_consumption_wh", "return_pump_mwh", 1e6],
  ["unserved_electricity_wh", "unserved_electricity_mwh", 1e6],
  ["electrical_demand_fulfilment", "electrical_demand_fulfilment", 1],
  ["water_demand_fulfilment", "water_demand_fulfilment", 1],
  ["water_shortfall_m3", "water_shortfall_m3", 1],
  ["returned_to_upper_m3", "returned_to_upper_m3", 1],
  ["upper_spill_m3", "upper_spill_m3", 1],
];

type Row = Record<string, unknown>;

export async function versionReport(pool: pg.Pool, versionId: string) {
  const v = (await pool.query(
    `SELECT v.version_id, v.version_number, v.label, v.bundle_sha256, v.normalized_sha256, v.approvals, v.summary, v.dataset_hashes,
            v.created_by, v.created_at, v.report_id, p.project_id, p.project_code, p.name, p.data_mode, p.source, p.builtin
       FROM project_versions v JOIN projects p USING (project_id) WHERE v.version_id = $1`, [versionId])).rows[0];
  if (!v) return null;
  const [validation, runs, approvals] = await Promise.all([
    v.report_id ? pool.query(`SELECT report_id, ready, counts, findings, created_at FROM validation_reports WHERE report_id = $1`, [v.report_id])
      : Promise.resolve({ rows: [] as Row[] }),
    pool.query(`SELECT simulation_run_id, scenario_id, scenario_name, dispatch_mode, start_utc, duration_hours, kpis,
                       validation->'passed' AS passed, validation->'max_abs_residual' AS residuals, provenance, created_at
                  FROM simulation_runs WHERE COALESCE(version_id, $2) = $1 ORDER BY created_at`,
      [versionId, v.builtin ? versionId : null]),
    pool.query(`SELECT parameter, value, unit, justification, approved_by, approved_at FROM assumption_approvals WHERE project_id = $1 ORDER BY parameter`,
      [v.project_id]),
  ]);
  const report = validation.rows[0] as Row | undefined;
  const findings = ((report?.findings as Row[] | undefined) ?? []).filter(f => f.severity !== "info");
  // Version approvals are the frozen set; the table may have moved on since the freeze.
  const frozen = (v.approvals ?? {}) as Record<string, unknown>;
  const assumptions = Object.keys(frozen).length
    ? Object.entries(frozen).map(([parameter, value]) => ({ parameter, value, ...(approvals.rows.find(a => a.parameter === parameter) ?? {}), frozen_value: value }))
    : approvals.rows;
  return {
    generated_at: new Date().toISOString(),
    project: { project_id: v.project_id, project_code: v.project_code, name: v.name, data_mode: v.data_mode, source: v.source, builtin: v.builtin },
    version: { version_id: v.version_id, version_number: v.version_number, label: v.label, bundle_sha256: v.bundle_sha256,
      normalized_sha256: v.normalized_sha256, created_by: v.created_by, created_at: v.created_at, summary: v.summary,
      datasets: Object.keys((v.dataset_hashes ?? {}) as object).length, dataset_hashes: v.dataset_hashes },
    assumptions,
    validation: report ? { report_id: report.report_id, ready: report.ready, counts: report.counts, created_at: report.created_at, findings } : null,
    runs: runs.rows.map(r => ({ simulation_run_id: r.simulation_run_id, scenario_id: r.scenario_id, scenario_name: r.scenario_name,
      dispatch_mode: r.dispatch_mode, start_utc: r.start_utc, duration_hours: r.duration_hours, conservation_passed: r.passed,
      max_abs_residual: r.residuals, kpis: r.kpis, created_at: r.created_at })),
    statement: `${v.project_code} digital twin built from ${v.builtin ? "the built-in synthetic configuration" : `uploaded ${v.data_mode} data`}. `
      + "Run values are simulated by the HydroGrid engine, not measured; forecasts and AI answers are not included. "
      + "Approved assumptions were confirmed by the named users and are not measured values.",
  };
}

export type VersionReport = NonNullable<Awaited<ReturnType<typeof versionReport>>>;

const cell = (x: unknown) => {
  if (x === null || x === undefined) return "";
  const s = x instanceof Date ? x.toISOString() : typeof x === "object" ? JSON.stringify(x) : String(x);
  // Quote, and neutralise spreadsheet formulas (CSV injection).
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};
const num = (x: unknown, d: number) => (typeof x === "number" ? +(x / d).toPrecision(10) : null);

export function reportCsv(r: VersionReport) {
  const head = ["project_code", "version_number", "bundle_sha256", "simulation_run_id", "scenario_id", "scenario_name", "dispatch_mode",
    "start_utc", "duration_hours", "conservation_passed", ...KPI_COLUMNS.map(c => c[1]), "data_basis"];
  const rows = r.runs.map(run => [r.project.project_code, r.version.version_number, r.version.bundle_sha256, run.simulation_run_id, run.scenario_id,
    run.scenario_name, run.dispatch_mode, run.start_utc, run.duration_hours, run.conservation_passed,
    ...KPI_COLUMNS.map(([k, , d]) => num((run.kpis as Row | null)?.[k], d)), "simulated"]);
  return [head, ...rows].map(line => line.map(cell).join(",")).join("\r\n") + "\r\n";
}

const esc = (x: unknown) => String(x ?? "—").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const fmt = (x: unknown, d = 1, digits = 3) => (typeof x === "number" ? (x / d).toLocaleString("en-GB", { maximumFractionDigits: digits }) : "—");
const date = (x: unknown) => (x ? esc(new Date(x as string).toISOString().replace("T", " ").slice(0, 16) + " UTC") : "—");

export function reportHtml(r: VersionReport) {
  const p = r.project, v = r.version;
  const summary = Object.entries((v.summary ?? {}) as Row).filter(([, x]) => typeof x !== "object");
  const tr = (cells: unknown[], tag = "td") => `<tr>${cells.map(c => `<${tag}>${c}</${tag}>`).join("")}</tr>`;
  const runs = r.runs.map(run => {
    const k = (run.kpis ?? {}) as Row;
    return tr([esc(run.scenario_id), esc(run.scenario_name), esc(run.dispatch_mode), date(run.start_utc), esc(run.duration_hours),
      fmt(k.hydro_generation_wh, 1e6), fmt(k.solar_generation_wh, 1e6), fmt(k.import_wh, 1e6), fmt(k.export_wh, 1e6),
      fmt(k.electrical_demand_fulfilment, 1, 4), fmt(k.water_demand_fulfilment, 1, 4), run.conservation_passed ? "passed" : "<b>failed</b>"]);
  }).join("");
  const counts = (r.validation?.counts ?? {}) as Row;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(p.project_code)} v${esc(v.version_number)} — project report</title>
<style>body{font:13px/1.45 system-ui,sans-serif;color:#111;max-width:1100px;margin:24px auto;padding:0 16px}h1{font-size:20px;margin:0}
h2{font-size:15px;margin:22px 0 6px;border-bottom:1px solid #ccc}table{border-collapse:collapse;width:100%;font-size:12px}
th,td{border:1px solid #ddd;padding:3px 6px;text-align:left;vertical-align:top}th{background:#f3f3f3}.note{background:#fff7e0;border:1px solid #e8d48a;padding:8px}
.mono{font-family:ui-monospace,monospace;font-size:11px;word-break:break-all}@media print{.noprint{display:none}}</style></head><body>
<p class="noprint"><button onclick="print()">Print / save as PDF</button></p>
<h1>${esc(p.project_code)} — ${esc(p.name)}</h1>
<p>Version ${esc(v.version_number)}${v.label ? ` (${esc(v.label)})` : ""} · frozen ${date(v.created_at)} by ${esc(v.created_by)} · report generated ${date(r.generated_at)}</p>
<p class="note">${esc(r.statement)}</p>
<h2>Data</h2><table>${tr(["Data mode", esc(p.data_mode)])}${tr(["Source", esc(p.source)])}${tr(["Datasets", esc(v.datasets)])}
${tr(["Bundle SHA-256", `<span class="mono">${esc(v.bundle_sha256)}</span>`])}${tr(["Normalised inputs SHA-256", `<span class="mono">${esc(v.normalized_sha256)}</span>`])}
${summary.map(([k, x]) => tr([esc(k.replace(/_/g, " ")), esc(x)])).join("")}</table>
<h2>Approved assumptions (${r.assumptions.length})</h2>${r.assumptions.length ? `<table>${tr(["Parameter", "Value", "Unit", "Justification", "Approved by", "Approved at"], "th")}
${r.assumptions.map((a: Row) => tr([esc(a.parameter), esc(typeof (a.frozen_value ?? a.value) === "object" ? JSON.stringify(a.frozen_value ?? a.value) : a.frozen_value ?? a.value),
    esc(a.unit), esc(a.justification), esc(a.approved_by), date(a.approved_at)])).join("")}</table>` : "<p>None required.</p>"}
<h2>Validation</h2>${r.validation ? `<p>${r.validation.ready ? "Ready" : "Not ready"} · ${Object.entries(counts).map(([k, x]) => `${esc(k)}: ${esc(typeof x === "object" ? JSON.stringify(x) : x)}`).join(" · ")} · ${date(r.validation.created_at)}</p>
${r.validation.findings.length ? `<table>${tr(["Layer", "Severity", "Dataset", "Message"], "th")}${r.validation.findings.map((f: Row) => tr([esc(f.layer), esc(f.severity), esc(f.dataset), esc(f.message)])).join("")}</table>` : "<p>No warnings or errors.</p>"}`
    : "<p>Built-in configuration: validated by the engine test suite, not by a project validation report.</p>"}
<h2>Runs (${r.runs.length}) — simulated</h2>${r.runs.length ? `<table>${tr(["Scenario", "Name", "Dispatch", "Start", "Hours", "Hydro MWh", "Solar MWh", "Import MWh", "Export MWh",
    "Electricity served", "Water served", "Conservation"], "th")}${runs}</table>` : "<p>No runs for this version yet.</p>"}
</body></html>`;
}
