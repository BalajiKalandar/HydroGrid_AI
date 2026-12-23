/**
 * U6 simulation-lab visuals. Inputs are persisted KPIs and engine steps of the compared runs; nothing is estimated here.
 */
import { MODE_COLOR } from '../lib/palette.ts';
import { MODE_LABEL } from '../lib/format.ts';
import { KPI_ROWS } from '../lib/kpiRows.ts';
import type { Kpis, Mode, Step } from '../lib/types.ts';
import { useApp } from '../store.ts';

type RunK = { dispatch_mode: Mode; kpis: Kpis };

/** Diverging bars: each KPI's change against the baseline mode, as a share of the larger magnitude. */
export function KpiDelta({ runs }: { runs: RunK[] }) {
  const base = runs[0];
  const rows = KPI_ROWS.map(r => {
    const b = r.value(base.kpis);
    const ds = runs.slice(1).map(x => r.value(x.kpis) - b);
    const scale = Math.max(Math.abs(b), ...runs.map(x => Math.abs(r.value(x.kpis))), 1e-9);
    return { r, ds, scale };
  }).filter(x => x.ds.some(d => Math.abs(d) > 1e-6 * x.scale));
  if (!rows.length) return <p className="text-sm text-ink-3">All KPIs are identical across the compared modes.</p>;
  return (
    <div className="space-y-2">
      {rows.map(({ r, ds, scale }) => (
        <div key={r.label} className="grid grid-cols-[minmax(10rem,14rem)_1fr] items-center gap-3 text-[12px]">
          <span className="truncate text-ink-2" title={r.label}>{r.label}</span>
          <div className="space-y-1">
            {ds.map((d, i) => {
              const m = runs[i + 1].dispatch_mode, w = Math.min(50, (Math.abs(d) / scale) * 50);
              return (
                <div key={m} className="relative h-4 rounded bg-panel-3" title={`${MODE_LABEL[m]}: ${r.deltaFormat(d)} vs ${MODE_LABEL[base.dispatch_mode]}`}>
                  <div className="absolute inset-y-0 left-1/2 w-px bg-line-strong" />
                  <div className="absolute inset-y-0.5 rounded-sm" style={{ background: MODE_COLOR[m], opacity: 0.85, width: `${Math.max(w, 0.6)}%`, left: d >= 0 ? '50%' : `${50 - Math.max(w, 0.6)}%` }} />
                  <span className={`absolute top-1/2 -translate-y-1/2 whitespace-nowrap text-[10.5px] font-medium tabular-nums text-ink ${d >= 0 ? 'right-[51%] pr-1' : 'left-[51%] pl-1'}`}>{r.deltaFormat(d)}</span>
                </div>
              );
            })}
          </div>
        </div>
      ))}
      <p className="text-[11px] text-ink-3">Bar length is the change relative to the largest absolute value of that KPI among the modes; the centre line is the baseline ({MODE_LABEL[base.dispatch_mode]}).</p>
    </div>
  );
}

/** Hour × mode heatmap of one engine quantity; click a cell to move the shared timeline to that hour. */
export function ModeHeatmap({ modes, values, unit, diverging = false }: { modes: Mode[]; values: number[][]; unit: string; diverging?: boolean }) {
  const setStep = useApp(s => s.setStep);
  const step = useApp(s => s.step);
  const n = values[0]?.length ?? 0;
  const max = Math.max(1e-9, ...values.flat().map(Math.abs));
  const color = (v: number) => {
    const t = Math.min(1, Math.abs(v) / max);
    if (!diverging) return `rgb(56 189 248 / ${0.06 + t * 0.9})`;
    return v >= 0 ? `rgb(45 212 191 / ${0.06 + t * 0.9})` : `rgb(167 139 250 / ${0.06 + t * 0.9})`;
  };
  return (
    <div className="space-y-1">
      {modes.map((m, r) => (
        <div key={m} className="grid grid-cols-[8.5rem_1fr] items-center gap-2">
          <span className="flex items-center gap-1.5 truncate text-[11.5px] text-ink-2"><i className="h-2 w-2 shrink-0 rounded-full" style={{ background: MODE_COLOR[m] }} />{MODE_LABEL[m]}</span>
          <div className="grid h-6 gap-px" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
            {values[r].map((v, h) => (
              <button key={h} onClick={() => setStep(h)} title={`${MODE_LABEL[m]} · hour ${h + 1}: ${v.toFixed(2)} ${unit}`} aria-label={`${MODE_LABEL[m]} hour ${h + 1} ${v.toFixed(2)} ${unit}`}
                className={`h-full rounded-[2px] ${h === step ? 'outline outline-2 outline-accent' : ''}`} style={{ background: color(v) }} />
            ))}
          </div>
        </div>
      ))}
      <div className="flex items-center justify-between pl-[9rem] text-[10.5px] text-ink-3">
        <span>hour 1</span>
        <span>{diverging ? `teal + / violet − · max |${max.toFixed(2)}| ${unit}` : `max ${max.toFixed(2)} ${unit}`}</span>
        <span>hour {n}</span>
      </div>
    </div>
  );
}

const RES: [string, string, number][] = [['residual_system_m3', 'System water balance', 1], ['residual_upper_m3', 'Upper reservoir', 1], ['residual_lower_m3', 'Lower reservoir', 1],
  ['residual_supply_ledger_m3', 'Supply ledger', 1], ['residual_electricity_w', 'Electricity balance (W)', 1]];

/** Largest absolute engine residual per run: an independent check that water and energy balances close. */
export function BalanceCheck({ modes, steps }: { modes: Mode[]; steps: Step[][] }) {
  const worst = (s: Step[], k: string) => Math.max(0, ...s.map(x => Math.abs(Number((x as unknown as Record<string, unknown>)[k] ?? 0))));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[12px]">
        <thead className="text-[11px] uppercase tracking-wide text-ink-3"><tr><th className="py-1 pr-3">Balance</th>{modes.map(m => <th key={m} className="pr-3">{MODE_LABEL[m]}</th>)}</tr></thead>
        <tbody className="tabular-nums">
          {RES.map(([k, label, tol]) => (
            <tr key={k} className="border-t border-line">
              <td className="py-1 pr-3 text-ink-2">{label}</td>
              {steps.map((s, i) => { const v = worst(s, k); return <td key={i} className={`pr-3 ${v <= tol ? 'text-emerald-300' : 'text-amber-300'}`}>{v <= tol ? '✓ ' : '! '}{v < 1e-3 ? '< 0.001' : v.toFixed(3)}</td>; })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-[11px] text-ink-3">Largest absolute hourly residual reported by the engine (m³ unless stated); ✓ when within 1 unit. Residuals are computed independently of the dispatch, so they verify conservation, not accuracy.</p>
    </div>
  );
}
