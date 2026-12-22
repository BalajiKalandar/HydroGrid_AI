/** Printable one-page run report (self-contained HTML, opened in a new tab; print to PDF). Pure, so it is unit-tested. */

export function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const num = (v: number, digits = 1) => v.toLocaleString('en-IN', { maximumFractionDigits: digits, minimumFractionDigits: 0 });

/** Unit-aware KPI formatting from the SI field suffix. */
export function formatKpi(key: string, value: unknown): string {
  if (typeof value !== 'number') return esc(value);
  if (key.endsWith('_wh')) return `${num(value / 1e6, 2)} MWh`;
  if (key.endsWith('_m3')) return Math.abs(value) >= 1e6 ? `${num(value / 1e6, 3)} Mm³` : `${num(value, 0)} m³`;
  if (key.includes('fulfilment')) return `${num(value * 100, 2)} %`;
  return num(value, 3);
}

const label = (key: string) => key.replace(/_(wh|m3)$/, '').replace(/_/g, ' ');

export interface ReportRun {
  simulation_run_id: string; scenario_id: string; scenario_name: string; dispatch_mode: string; start_utc: string; end_utc: string;
  duration_hours: number; engine_version: string; kpis: object; limitations: string[];
  validation?: { passed?: boolean; max_abs_residual?: Record<string, number> };
  summary?: { steps_with_unserved_load?: number; steps_with_water_shortfall?: number; flags?: string[] };
  /** DR-002: lowest service-tank level per service over the run and total released (absent before DR-002). */
  tanks?: { service: string; lowest_m3: number; capacity_m3: number; released_m3: number }[];
  detection_evaluation?: { precision: number | null; recall: number | null; false_positive_detections: number; missed_events: number } | null;
}
export interface ReportAlarm { category: string; asset_code: string; severity: string; detected_utc: string; onset_utc?: string }

export function reportHtml(run: ReportRun, alarms: ReportAlarm[], generatedUtc: string): string {
  const kpis = Object.entries(run.kpis).map(([k, v]) => `<tr><td>${esc(label(k))}</td><td class="n">${formatKpi(k, v)}</td></tr>`).join('');
  const residuals = Object.entries(run.validation?.max_abs_residual ?? {})
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${esc(Number(v).toExponential(1))}</td></tr>`).join('');
  const alarmRows = alarms.length
    ? alarms.map(a => `<tr><td>${esc(a.category)}</td><td>${esc(a.asset_code)}</td><td>${esc(a.severity)}</td><td>${esc(a.detected_utc)}</td></tr>`).join('')
    : '<tr><td colspan="4">No detector alarms.</td></tr>';
  const d = run.detection_evaluation;
  const pctOrNa = (v: number | null | undefined) => (v == null ? 'n/a' : `${num(v * 100, 0)} %`);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>HydroGrid run report ${esc(run.scenario_id)}</title>
<style>body{font:12px/1.45 system-ui,Segoe UI,sans-serif;color:#111;margin:24px;max-width:900px}h1{font-size:18px;margin:0}h2{font-size:13px;margin:16px 0 4px;border-bottom:1px solid #ccc}
table{border-collapse:collapse;width:100%}td,th{padding:2px 6px;border-bottom:1px solid #eee;text-align:left;vertical-align:top}.n{text-align:right;font-variant-numeric:tabular-nums}
.banner{background:#fff4d6;border:1px solid #e0b84c;padding:6px 8px;margin:8px 0}.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.muted{color:#555}@media print{body{margin:10mm}}</style></head><body>
<h1>HydroGrid AI · run report</h1>
<div class="muted">${esc(run.scenario_id)} · ${esc(run.scenario_name)} · ${esc(run.dispatch_mode)} · ${esc(run.duration_hours)} h from ${esc(run.start_utc)} UTC</div>
<div class="banner"><b>Synthetic, simulated data.</b> HG-001 is a fictional case; values are engine calculations, not measurements, and carry no real-world accuracy claim. Advisory only: nothing here was actuated.</div>
<div class="grid"><div><h2>Key results</h2><table>${kpis}</table></div><div>
<h2>Conservation checks</h2><p>Validation: <b>${run.validation?.passed ? 'passed' : 'not passed'}</b> (every hour checked for water, energy and pumping balance).</p>
<table><tr><th>max |residual|</th><th class="n">value</th></tr>${residuals}</table>
<h2>Service</h2><p>Hours with unserved electricity: ${esc(run.summary?.steps_with_unserved_load ?? 'n/a')} · hours with water shortfall: ${esc(run.summary?.steps_with_water_shortfall ?? 'n/a')}</p>
${run.tanks?.length ? `<h2>Service tanks (DR-002, provisional)</h2><p>${run.tanks.map(t => `${esc(t.service)}: lowest ${num(t.lowest_m3, 0)} of ${num(t.capacity_m3, 0)} m³, released ${num(t.released_m3, 0)} m³`).join(' · ')}</p>` : ''}
<h2>Detection (synthetic ground truth)</h2><p>${d ? `precision ${pctOrNa(d.precision)} · recall ${pctOrNa(d.recall)} · false alarms ${esc(d.false_positive_detections)} · missed ${esc(d.missed_events)}` : 'No injected events to evaluate.'}</p>
</div></div>
<h2>Detector alarms</h2><table><tr><th>Alarm</th><th>Asset</th><th>Severity</th><th>Raised (UTC)</th></tr>${alarmRows}</table>
<h2>Limitations</h2><ul>${run.limitations.map(l => `<li>${esc(l)}</li>`).join('')}</ul>
<p class="muted">Run ${esc(run.simulation_run_id)} · engine ${esc(run.engine_version)} · generated ${esc(generatedUtc)} UTC</p>
</body></html>`;
}

export function openReport(html: string) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
