import { useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { GitCompareArrows } from 'lucide-react';
import { stepsQuery, useRuns } from '../api.ts';
import { useApp } from '../store.ts';
import { istLabel, MODE_LABEL } from '../lib/format.ts';
import { KPI_ROWS } from '../lib/kpiRows.ts';
import { runDiff } from '../lib/runDiff.ts';
import { stepSeries } from '../lib/series.ts';
import type { RunListItem } from '../lib/types.ts';
import { TimeChart } from './Chart.tsx';
import { Badge, Card, Empty, TABLE } from './ui.tsx';

const label = (r: RunListItem) => `${r.scenario_name} · ${MODE_LABEL[r.dispatch_mode]} · ${istLabel(r.start_utc)} · ${r.duration_hours} h`;
const A = '#7aa2c8', B = '#e0a050';

/** Any two persisted runs side by side, e.g. a scenario and its what-if variant. Computed from stored KPIs and steps. */
export function RunVersus() {
  const runs = useRuns();
  const current = useApp(s => s.runId);
  const list = runs.data ?? [];
  const [aId, setA] = useState<string>();
  const [bId, setB] = useState<string>();
  const b = list.find(r => r.simulation_run_id === (bId ?? current)) ?? list[0];
  const a = list.find(r => r.simulation_run_id === aId)
    ?? list.find(r => r !== b && r.scenario_id === b?.scenario_id && r.start_utc === b?.start_utc && !r.custom_events)
    ?? list.find(r => r !== b);
  if (list.length < 2 || !a || !b) return null;
  const pick = (value: string, set: (v: string) => void, aria: string) => (
    <select className="w-full px-2 py-1.5 text-[13px]" value={value} onChange={e => set(e.target.value)} aria-label={aria}>
      {list.map(r => <option key={r.simulation_run_id} value={r.simulation_run_id}>{label(r)}{r.custom_events ? ` (+${r.custom_events} what-if)` : ''}</option>)}
    </select>
  );
  const diff = runDiff(a, b);
  return (
    <Card icon={GitCompareArrows} title="Run versus run" subtitle="Any two persisted runs, e.g. a scenario and its what-if variant; Δ is B − A">
      <div className="mb-3 grid gap-2 md:grid-cols-2">
        <label className="text-xs text-ink-2"><span style={{ color: A }}>■</span> A (reference){pick(a.simulation_run_id, setA, 'Reference run A')}</label>
        <label className="text-xs text-ink-2"><span style={{ color: B }}>■</span> B{pick(b.simulation_run_id, setB, 'Run B')}</label>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-ink-3">
        {diff.sameWindow ? <Badge tone="green">same weather and demand window</Badge> : <Badge tone="amber">different windows: compare with care</Badge>}
        {a.simulation_run_id === b.simulation_run_id ? <span>Same run selected twice.</span>
          : <span>Differs in: {diff.differences.length ? diff.differences.join('; ') : 'nothing in the request (same inputs)'}.</span>}
      </div>
      <table className={TABLE} aria-label="Run versus run KPIs">
        <thead><tr><th>Metric</th><th>A</th><th>B</th><th>Δ (B − A)</th></tr></thead>
        <tbody className="tabular-nums text-ink">{KPI_ROWS.map(({ label: l, value, format, deltaFormat }) => {
          const d = value(b.kpis) - value(a.kpis);
          return <tr key={l}><td className="text-ink-2">{l}</td><td>{format(value(a.kpis))}</td><td>{format(value(b.kpis))}</td>
            <td className={Math.abs(d) > 1e-9 ? '' : 'text-ink-3'}>{Math.abs(d) > 1e-9 ? deltaFormat(d) : '—'}</td></tr>;
        })}</tbody>
      </table>
      {diff.sameWindow && a.simulation_run_id !== b.simulation_run_id && <VersusCharts a={a.simulation_run_id} b={b.simulation_run_id} />}
      <p className="mt-2 text-xs text-ink-3">From persisted KPIs and hourly steps (no LLM). Synthetic case; not a prediction for real infrastructure.</p>
    </Card>
  );
}

function VersusCharts({ a, b }: { a: string; b: string }) {
  const results = useQueries({ queries: [stepsQuery(a), stepsQuery(b)] });
  const [sa, sb] = useMemo(() => results.map(r => (r.data ? stepSeries(r.data) : undefined)), [results]);
  if (!sa || !sb) return <Empty>Loading hourly results…</Empty>;
  const shortfall = (s: typeof sa) => s.labels.map((_, i) => (['environment', 'municipal', 'industrial', 'agricultural'] as const)
    .reduce((t, c) => t + s.supplyShortfallM3(c)[i], 0));
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-3">
      <Card title="Upper storage" subtitle="MCM"><TimeChart labels={sa.labels} yName="MCM" height={200}
        series={[{ name: 'A', data: sa.upperMcm, color: A }, { name: 'B', data: sb.upperMcm, color: B, dashed: true }]} /></Card>
      <Card title="Water shortfall" subtitle="m³ per hour"><TimeChart labels={sa.labels} yName="m³" height={200}
        series={[{ name: 'A', data: shortfall(sa), color: A }, { name: 'B', data: shortfall(sb), color: B, dashed: true }]} /></Card>
      <Card title="Unserved electricity" subtitle="MW"><TimeChart labels={sa.labels} yName="MW" height={200}
        series={[{ name: 'A', data: sa.unservedMw, color: A }, { name: 'B', data: sb.unservedMw, color: B, dashed: true }]} /></Card>
    </div>
  );
}
