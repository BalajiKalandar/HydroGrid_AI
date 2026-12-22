/** Run export (CSV): hourly engine records and run KPIs, labelled synthetic. Pure, so it is unit-tested. */

type Scalar = string | number | boolean | null;
type Rec = Record<string, unknown>;

/** Ground truth an operator cannot observe stays out of exports, as it does for the assistant. */
const HIDDEN = new Set(['active_events', 'leak_volume_m3', 'ac', 'hydraulics']);

/** Flatten one level of nested objects (load_served_w.municipal) and join arrays; skip hidden and deep fields. */
export function flatten(record: Rec): Record<string, Scalar> {
  const out: Record<string, Scalar> = {};
  for (const [k, v] of Object.entries(record)) {
    if (HIDDEN.has(k)) continue;
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) out[k] = v as Scalar;
    else if (Array.isArray(v)) out[k] = v.every(x => x === null || typeof x !== 'object') ? v.join(';') : null;
    else if (typeof v === 'object') {
      for (const [k2, v2] of Object.entries(v as Rec)) {
        if (v2 === null || ['string', 'number', 'boolean'].includes(typeof v2)) out[`${k}.${k2}`] = v2 as Scalar;
      }
    }
  }
  return out;
}

function cell(v: Scalar | undefined): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // Quote when needed; prefix formula-like text so spreadsheets never evaluate it.
  const safe = /^[=+\-@]/.test(s) && typeof v === 'string' ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(rows: Record<string, Scalar>[], header: string[] = []): string {
  const columns = [...new Set(rows.flatMap(r => Object.keys(r)))];
  const lines = header.map(h => `# ${h}`);
  lines.push(columns.map(c => cell(c)).join(','));
  for (const r of rows) lines.push(columns.map(c => cell(r[c])).join(','));
  return lines.join('\r\n') + '\r\n';
}

export interface ExportRun { simulation_run_id: string; scenario_id: string; dispatch_mode: string; engine_version?: string; kpis?: object; start_utc: string }

export function runHeader(run: ExportRun): string[] {
  return [
    'HydroGrid AI - HG-001 fictional synthetic case. Simulated values, not measurements. SI units (W, Wh, m3, m).',
    `run ${run.simulation_run_id} | ${run.scenario_id} | ${run.dispatch_mode} | start ${run.start_utc} (UTC)${run.engine_version ? ` | engine ${run.engine_version}` : ''}`,
  ];
}

export function stepsCsv(run: ExportRun, steps: Rec[]): string {
  return toCsv(steps.map(flatten), runHeader(run));
}

export function kpisCsv(run: ExportRun): string {
  return toCsv(Object.entries(run.kpis ?? {}).map(([kpi, value]) => ({ kpi, value: typeof value === 'number' ? value : String(value) })), runHeader(run));
}

export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
