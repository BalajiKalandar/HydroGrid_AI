import { useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { errorText, stepsQuery, useComparison, useCreateComparison, useScenarios } from '../api.ts';
import { useApp } from '../store.ts';
import { TimeChart } from '../components/Chart.tsx';
import { Badge, Card, Empty } from '../components/ui.tsx';
import { istLabel, m3, mcm, mwh, MODE_LABEL, pct, signedMwh } from '../lib/format.ts';
import { stepSeries } from '../lib/series.ts';
import type { Kpis, Mode } from '../lib/types.ts';

const MODES: Mode[] = ['water_priority', 'grid_priority', 'hybrid', 'manual'];
const MODE_COLOR: Record<Mode, string> = { water_priority: '#0d9488', grid_priority: '#059669', hybrid: '#7c3aed', manual: '#ea580c' };
const ROWS: [string, (k: Kpis) => string][] = [
  ['Net grid exchange (+export / −import)', k => signedMwh(k.net_export_wh)],
  ['Import', k => mwh(k.import_wh)], ['Export', k => mwh(k.export_wh)],
  ['Hydro generation', k => mwh(k.hydro_generation_wh)], ['Solar generation', k => mwh(k.solar_generation_wh)],
  ['Return pump energy', k => mwh(k.return_pump_consumption_wh)],
  ['Water pumped to upper', k => m3(k.pumped_from_lower_m3)],
  ['Recoverable from pumped water (est.)', k => mwh(k.recoverable_from_pumped_water_wh)],
  ['Upper storage at end', k => mcm(k.upper_final_m3)], ['Lower storage at end', k => mcm(k.lower_final_m3)],
  ['Electricity served', k => pct(k.electrical_demand_fulfilment)], ['Water demand met', k => pct(k.water_demand_fulfilment)],
  ['Spill (upper / lower)', k => `${m3(k.upper_spill_m3)} / ${m3(k.lower_spill_downstream_m3)}`],
];

export function Operations() {
  const { comparisonId, setComparison, setRun, setScreen } = useApp();
  const scenarios = useScenarios();
  const create = useCreateComparison();
  const comparison = useComparison(comparisonId);
  const [scenarioId, setScenarioId] = useState('SCN-004');
  const [modes, setModes] = useState<Mode[]>(['water_priority', 'grid_priority']);
  const [hours, setHours] = useState(48);
  const [fraction, setFraction] = useState(0.5);
  const scenario = scenarios.data?.find(s => s.scenario_id === scenarioId);
  const submit = async () => {
    if (!scenario) return;
    const result = await create.mutateAsync({ schema_version: '1.0.0', scenario_id: scenario.scenario_id, start_utc: scenario.default_start_utc,
      duration_hours: hours, modes, ...(modes.includes('manual') ? { manual_pump_fraction: fraction } : {}) });
    setComparison(result.comparison_id);
  };
  const runs = comparison.data?.runs ?? [];
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-semibold text-slate-800">Operations · dispatch mode comparison</h2>
      <Card title="Compare modes on identical initial state, forcing, availability and demand">
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="text-xs text-slate-600">Scenario
            <select className="mt-1 block rounded-md border border-slate-300 px-2 py-1 text-sm" value={scenarioId} onChange={e => setScenarioId(e.target.value)}>
              {scenarios.data?.map(s => <option key={s.scenario_id} value={s.scenario_id}>{s.scenario_id} · {s.name}</option>)}
            </select>
          </label>
          <label className="text-xs text-slate-600">Duration
            <select className="mt-1 block rounded-md border border-slate-300 px-2 py-1 text-sm" value={hours} onChange={e => setHours(Number(e.target.value))}>
              {[24, 48, 72].map(h => <option key={h} value={h}>{h} h</option>)}
            </select>
          </label>
          <fieldset className="flex gap-3">
            {MODES.map(m => (
              <label key={m} className="flex items-center gap-1">
                <input type="checkbox" checked={modes.includes(m)} onChange={e => setModes(e.target.checked ? [...modes, m] : modes.filter(x => x !== m))} />{MODE_LABEL[m]}
              </label>
            ))}
          </fieldset>
          {modes.includes('manual') && (
            <label className="text-xs text-slate-600">Manual pump {Math.round(fraction * 100)}%
              <input type="range" min={0} max={1} step={0.05} value={fraction} onChange={e => setFraction(Number(e.target.value))} className="block" />
            </label>
          )}
          <button className="rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white disabled:opacity-50" disabled={modes.length < 2 || !scenario || create.isPending} onClick={submit}>
            {create.isPending ? 'Simulating…' : 'Run comparison'}
          </button>
        </div>
        {scenario && <p className="mt-2 text-xs text-slate-500">{scenario.expected_behaviour} Start {istLabel(scenario.default_start_utc)}.</p>}
        {create.isError && <p className="mt-2 text-sm text-red-700">{errorText(create.error)}</p>}
      </Card>
      {!comparison.data ? <Empty>Run a comparison to see export versus recirculation side by side.</Empty> : (
        <>
          <div className="flex items-center gap-2">
            {comparison.data.identical_inputs ? <Badge tone="green">Identical inputs verified</Badge> : <Badge tone="red">Inputs differ — not comparable</Badge>}
            <span className="text-xs text-slate-500">Comparison {comparison.data.comparison_id.slice(0, 8)} · {comparison.data.request.scenario_id}</span>
          </div>
          <Card title="Key results">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr><th className="py-1">Metric</th>{runs.map(r => (
                  <th key={r.dispatch_mode}>
                    <button className="hover:underline" style={{ color: MODE_COLOR[r.dispatch_mode] }} onClick={() => { setRun(r.simulation_run_id); setScreen('overview'); }}>
                      {MODE_LABEL[r.dispatch_mode]} ↗
                    </button>
                  </th>))}</tr>
              </thead>
              <tbody className="tabular-nums">
                {ROWS.map(([label, f]) => <tr key={label} className="border-t border-slate-100"><td className="py-1 text-slate-600">{label}</td>{runs.map(r => <td key={r.dispatch_mode}>{f(r.kpis)}</td>)}</tr>)}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-slate-500">Pumping returns water uphill at a net energy loss (~64% nominal round trip); external energy is always required. No perpetual generation.</p>
          </Card>
          <ComparisonCharts runs={runs.map(r => ({ mode: r.dispatch_mode, id: r.simulation_run_id }))} />
        </>
      )}
    </div>
  );
}

function ComparisonCharts({ runs }: { runs: { mode: Mode; id: string }[] }) {
  const results = useQueries({ queries: runs.map(r => stepsQuery(r.id)) });
  const series = useMemo(() => results.map(r => (r.data ? stepSeries(r.data) : undefined)), [results]);
  if (series.some(s => !s)) return <Empty>Loading mode results…</Empty>;
  const labels = series[0]!.labels;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Upper reservoir storage by mode">
        <TimeChart labels={labels} yName="MCM" series={runs.map((r, i) => ({ name: MODE_LABEL[r.mode], data: series[i]!.upperMcm, color: MODE_COLOR[r.mode] }))} />
      </Card>
      <Card title="Net grid exchange by mode (+export / −import)">
        <TimeChart labels={labels} yName="MW" series={runs.map((r, i) => ({ name: MODE_LABEL[r.mode], data: series[i]!.exportMw.map((e, k) => e - series[i]!.importMw[k]), color: MODE_COLOR[r.mode] }))} />
      </Card>
      <Card title="Return pumping by mode" className="lg:col-span-2">
        <TimeChart labels={labels} yName="MW" series={runs.map((r, i) => ({ name: MODE_LABEL[r.mode], data: series[i]!.pumpMw, color: MODE_COLOR[r.mode] }))} />
      </Card>
    </div>
  );
}
