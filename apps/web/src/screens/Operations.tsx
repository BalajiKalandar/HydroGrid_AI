import { useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { deleteComparison, errorText, stepsQuery, useComparison, useComparisons, useCreateComparison, useDemo, useResetDemo, useScenarios, useSeedDemo } from '../api.ts';
import { useApp } from '../store.ts';
import { TimeChart } from '../components/Chart.tsx';
import { ForecastPanel } from '../components/ForecastPanel.tsx';
import { Badge, Card, Empty, PageHeader, TABLE } from '../components/ui.tsx';
import { MODE_COLOR, MODE_DASHED } from '../lib/palette.ts';
import { Activity, BarChart3, CalendarClock, FlaskConical, GitCompareArrows, Grid3x3, Lightbulb, PlayCircle, Scale, Settings2 } from 'lucide-react';
import { BalanceCheck, KpiDelta, ModeHeatmap } from '../components/LabViz.tsx';
import { istLabel, m3, mcm, mwh, MODE_LABEL, pct, signedMwh } from '../lib/format.ts';
import { stepSeries } from '../lib/series.ts';
import { comparisonNarrative } from '../lib/comparison.ts';
import { KPI_ROWS } from '../lib/kpiRows.ts';
import { RunVersus } from '../components/RunVersus.tsx';
import { Uploads } from '../components/Uploads.tsx';
import { AuditLog } from '../components/AuditLog.tsx';
import { Users } from '../components/Users.tsx';
import { SystemStatus } from '../components/SystemStatus.tsx';
import { useSession } from '../components/Auth.tsx';
import { EventBuilder } from '../components/RunBar.tsx';
import { eventProblems, type CustomEvent } from '../lib/customEvents.ts';
import type { Kpis, Mode } from '../lib/types.ts';

const MODES: Mode[] = ['water_priority', 'grid_priority', 'hybrid', 'manual'];
const ROWS = KPI_ROWS.filter(r => r.label !== 'Water shortfall' && r.label !== 'Unserved electricity');

type LabTab = 'lab' | 'forecast' | 'admin';
const LAB_TABS: { id: LabTab; label: string; icon: typeof FlaskConical; hint: string }[] = [
  { id: 'lab', label: 'Simulation lab', icon: FlaskConical, hint: 'Compare dispatch modes under identical inputs' },
  { id: 'forecast', label: 'Look-ahead forecast', icon: CalendarClock, hint: '24-hour causal forecast from the selected hour' },
  { id: 'admin', label: 'Demo, data and admin', icon: Settings2, hint: 'Demo set, uploads, system status, audit and users' },
];

export function Operations() {
  const { comparisonId, setComparison } = useApp();
  const comparison = useComparison(comparisonId);
  const [tab, setTab] = useState<LabTab>('lab');
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Operations" title="Simulation laboratory"><Badge tone="amber">synthetic · simulated</Badge><Badge tone="slate">advisory only · no actuation</Badge></PageHeader>
      <nav className="flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]" role="tablist" aria-label="Operations sections">
        {LAB_TABS.map(({ id, label, icon: Icon, hint }) => (
          <button key={id} role="tab" aria-selected={tab === id} title={hint} onClick={() => setTab(id)}
            className={`-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-[13px] font-medium transition-colors ${tab === id ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink-2'}`}>
            <Icon size={14} aria-hidden />{label}
          </button>
        ))}
      </nav>
      {tab === 'lab' && <>
        <NewComparison />
        <History selected={comparisonId} onSelect={setComparison} />
        {!comparison.data ? <Empty>Run or select a comparison to see the dispatch modes side by side.</Empty> : <ComparisonView data={comparison.data} />}
        <RunVersus />
      </>}
      {tab === 'forecast' && <ForecastPanel />}
      {tab === 'admin' && <>
        <DemoPanel />
        <Uploads />
        <SystemStatus />
        <AuditLog />
        <Users />
      </>}
    </div>
  );
}

function DemoPanel() {
  const demo = useDemo();
  const seed = useSeedDemo();
  const reset = useResetDemo();
  const { setRun, setComparison } = useApp();
  const [phrase, setPhrase] = useState('');
  const [confirming, setConfirming] = useState(false);
  const busy = seed.isPending || reset.isPending;
  const afterSeed = (comparisons: { key: string; comparison_id: string }[]) => {
    setRun(undefined);
    setComparison(comparisons.find(c => c.key === 'export_vs_recirculation')?.comparison_id);
  };
  return (
    <Card icon={PlayCircle} title="Demo preparation" actions={<Badge tone="amber">synthetic data only</Badge>}>
      <p className="mb-2 text-sm text-ink-2">
        Prepares the fixed demo set: {demo.data?.comparisons.map(c => c.title).join(', ')}{demo.data?.runs.length ? `, plus ${demo.data.runs.map(r => r.title).join(', ')}` : ''}.
        Runs are deterministic, so preparing twice changes nothing.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button className="rounded-md bg-accent-strong px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-400 disabled:opacity-40" disabled={busy}
          onClick={async () => afterSeed((await seed.mutateAsync()).comparisons)}>{seed.isPending ? 'Preparing…' : 'Prepare demo'}</button>
        {demo.data?.reset_enabled ? (
          confirming ? (
            <>
              <input className="w-56 rounded-md border border-red-500/50 px-2 py-1 text-sm" placeholder={`Type: ${demo.data.reset_phrase}`} value={phrase} onChange={e => setPhrase(e.target.value)} aria-label="Reset confirmation phrase" />
              <button className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50" disabled={busy || phrase !== demo.data.reset_phrase}
                onClick={async () => {
                  const result = await reset.mutateAsync({ confirm: phrase, reseed: true });
                  setConfirming(false); setPhrase('');
                  afterSeed(result.seeded?.comparisons ?? []);
                }}>{reset.isPending ? 'Resetting…' : 'Delete all runs and re-prepare'}</button>
              <button className="text-sm text-ink-2 hover:underline" onClick={() => { setConfirming(false); setPhrase(''); }}>Cancel</button>
            </>
          ) : <button className="rounded-md border border-red-500/50 px-3 py-1.5 text-sm text-red-300 hover:bg-red-500/15" disabled={busy} onClick={() => setConfirming(true)}>Reset demo…</button>
        ) : <span className="text-xs text-ink-3">Reset is disabled on this server.</span>}
      </div>
      {confirming && <p className="mt-2 text-xs text-red-300">Reset deletes every persisted simulation run and comparison (the asset registry is kept), then re-prepares the demo set.</p>}
      {(seed.isError || reset.isError) && <p className="mt-2 text-sm text-red-300">{errorText(seed.error ?? reset.error)}</p>}
      {reset.data && <p className="mt-2 text-xs text-ink-3">Reset deleted {reset.data.deleted.simulation_runs} runs and {reset.data.deleted.comparisons} comparisons.</p>}
    </Card>
  );
}

function NewComparison() {
  const setComparison = useApp(s => s.setComparison);
  const scenarios = useScenarios();
  const create = useCreateComparison();
  const [scenarioId, setScenarioId] = useState('SCN-004');
  const [modes, setModes] = useState<Mode[]>(['water_priority', 'grid_priority']);
  const [hours, setHours] = useState(48);
  const [fraction, setFraction] = useState(0.5);
  const [events, setEvents] = useState<CustomEvent[]>([]);
  const scenario = scenarios.data?.find(s => s.scenario_id === scenarioId);
  const problems = eventProblems(events, hours, (scenario?.physical_events ?? []) as CustomEvent[]);
  const submit = async () => {
    if (!scenario || problems.length) return;
    const result = await create.mutateAsync({ schema_version: '1.0.0', scenario_id: scenario.scenario_id, start_utc: scenario.default_start_utc,
      duration_hours: hours, modes, ...(modes.includes('manual') ? { manual_pump_fraction: fraction } : {}),
      ...(events.length ? { extra_events: events } : {}) });
    setComparison(result.comparison_id);
  };
  return (
    <Card icon={FlaskConical} title="New comparison" subtitle="Identical initial state, forcing, availability and demand; only the dispatch rule differs">
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="text-xs text-ink-2">Scenario
          <select className="mt-1 block rounded-md border border-line-strong px-2 py-1 text-sm" value={scenarioId} onChange={e => setScenarioId(e.target.value)}>
            {scenarios.data?.map(s => <option key={s.scenario_id} value={s.scenario_id}>{s.scenario_id} · {s.name}</option>)}
          </select>
        </label>
        <label className="text-xs text-ink-2">Duration
          <select className="mt-1 block rounded-md border border-line-strong px-2 py-1 text-sm" value={hours} onChange={e => setHours(Number(e.target.value))}>
            {[24, 48, 72].map(h => <option key={h} value={h}>{h} h</option>)}
          </select>
        </label>
        <fieldset className="flex gap-3" aria-label="Modes (first checked is the baseline)">
          {MODES.map(m => (
            <label key={m} className="flex items-center gap-1">
              <input type="checkbox" checked={modes.includes(m)} onChange={e => setModes(e.target.checked ? [...modes, m] : modes.filter(x => x !== m))} />{MODE_LABEL[m]}
            </label>
          ))}
        </fieldset>
        {modes.includes('manual') && (
          <label className="text-xs text-ink-2">Manual pump {Math.round(fraction * 100)}%
            <input type="range" min={0} max={1} step={0.05} value={fraction} onChange={e => setFraction(Number(e.target.value))} className="block" />
          </label>
        )}
        <button className="rounded-md bg-accent-strong px-3 py-1.5 font-medium text-white hover:bg-sky-400 disabled:opacity-40" disabled={modes.length < 2 || !scenario || create.isPending || problems.length > 0} onClick={submit}>
          {create.isPending ? 'Simulating…' : 'Run comparison'}
        </button>
      </div>
      <div className="mt-3 max-w-xl"><EventBuilder events={events} setEvents={setEvents} hours={hours} /></div>
      {problems.map(p => <p key={p} className="text-xs text-red-300">{p}</p>)}
      {scenario && <p className="mt-2 text-xs text-ink-3">{scenario.expected_behaviour} Start {istLabel(scenario.default_start_utc)}. Baseline = first checked mode ({modes[0] ? MODE_LABEL[modes[0]] : '—'}).</p>}
      {create.isPending && <div className="mt-3 flex items-center gap-2 text-xs text-ink-2" role="status"><span className="hg-pulse h-2 w-2 rounded-full bg-accent" />
        Simulating {modes.length} modes × {hours} h on the server… (the request returns when every mode has finished; progress per hour is not reported)</div>}
      {create.isError && <p className="mt-2 text-sm text-red-300">{errorText(create.error)}</p>}
    </Card>
  );
}

function History({ selected, onSelect }: { selected?: string; onSelect: (id?: string) => void }) {
  const list = useComparisons();
  const session = useSession();
  if (!list.data?.length) return null;
  const remove = async () => {
    if (!selected || !window.confirm('Delete this saved comparison? Its runs are kept and can be deleted separately.')) return;
    try { await deleteComparison(selected); onSelect(undefined); await list.refetch(); } catch (err) { window.alert(errorText(err)); }
  };
  return (
    <div className="flex items-center gap-2">
    {selected && (!session || session.role === 'operator') && <button className="order-last text-xs text-ink-3 hover:text-red-300" onClick={remove}>Delete comparison</button>}
    <label className="flex items-center gap-2 text-sm text-ink-2">Saved comparisons
      <select className="rounded-md border border-line-strong px-2 py-1 text-sm" value={selected ?? ''} onChange={e => onSelect(e.target.value || undefined)}>
        <option value="">Select…</option>
        {list.data.map(c => (
          <option key={c.comparison_id} value={c.comparison_id}>
            {c.scenario_id} · {c.modes.map(m => MODE_LABEL[m]).join(' vs ')} · {c.duration_hours} h · {istLabel(c.start_utc)}
          </option>
        ))}
      </select>
    </label>
    </div>
  );
}

function ComparisonView({ data }: { data: NonNullable<ReturnType<typeof useComparison>['data']> }) {
  const { setRun, setScreen } = useApp();
  const runs = data.runs;
  const baseline = runs[0];
  const narrative = useMemo(() => comparisonNarrative(runs), [runs]);
  return (
    <>
      <div className="flex items-center gap-2">
        {data.identical_inputs ? <Badge tone="green">Identical inputs verified</Badge> : <Badge tone="red">Inputs differ — not comparable</Badge>}
        <span className="text-xs text-ink-3">{data.request.scenario_id}{data.request.extra_events?.length ? ` + ${data.request.extra_events.length} what-if event${data.request.extra_events.length > 1 ? 's' : ''}` : ''} · {data.request.duration_hours} h from {istLabel(data.request.start_utc)} · baseline {MODE_LABEL[baseline.dispatch_mode]}</span>
      </div>
      <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
        <Card icon={GitCompareArrows} title="Key results" subtitle="Δ versus baseline in brackets">
          <table className={TABLE}>
            <thead>
              <tr><th>Metric</th>{runs.map((r, i) => (
                <th key={r.dispatch_mode}>
                  <button className="inline-flex items-center gap-1.5 normal-case tracking-normal text-ink hover:underline" title="Open this run on the Overview" onClick={() => { setRun(r.simulation_run_id); setScreen('overview'); }}>
                    <span className="h-2 w-2 rounded-full" style={{ background: MODE_COLOR[r.dispatch_mode] }} aria-hidden />
                    {MODE_LABEL[r.dispatch_mode]}{i === 0 ? ' (baseline)' : ''} ↗
                  </button>
                </th>))}</tr>
            </thead>
            <tbody className="tabular-nums text-ink">
              {ROWS.map(({ label, value, format, deltaFormat }) => (
                <tr key={label}>
                  <td className="text-ink-2">{label}</td>
                  {runs.map((r, i) => {
                    const d = value(r.kpis) - value(baseline.kpis);
                    return (
                      <td key={r.dispatch_mode}>
                        {format(value(r.kpis))}
                        {i > 0 && Math.abs(d) > 1e-9 && <span className="ml-1 text-xs text-ink-3">({deltaFormat(d)})</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card icon={Lightbulb} title="What the numbers show">
          {narrative.length ? <ul className="list-disc space-y-2 pl-5 text-sm">{narrative.map(line => <li key={line}>{line}</li>)}</ul> : <Empty>No differences to explain.</Empty>}
          <p className="mt-3 text-xs text-ink-3">Computed directly from persisted KPIs (no LLM). Synthetic case; not a prediction for real infrastructure.</p>
        </Card>
      </div>
      {runs.length > 1 && <Card icon={Activity} title="What changes against the baseline" subtitle="KPI differences per mode (persisted run KPIs)">
        <KpiDelta runs={runs} />
      </Card>}
      <ComparisonCharts runs={runs.map(r => ({ mode: r.dispatch_mode, id: r.simulation_run_id }))} />
    </>
  );
}

function ComparisonCharts({ runs }: { runs: { mode: Mode; id: string }[] }) {
  const results = useQueries({ queries: runs.map(r => stepsQuery(r.id)) });
  const series = useMemo(() => results.map(r => (r.data ? stepSeries(r.data) : undefined)), [results]);
  if (series.some(s => !s)) return <Empty>Loading mode results…</Empty>;
  const labels = series[0]!.labels;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card icon={BarChart3} title="Upper reservoir storage by mode">
        <TimeChart labels={labels} yName="MCM" series={runs.map((r, i) => ({ name: MODE_LABEL[r.mode], data: series[i]!.upperMcm, color: MODE_COLOR[r.mode], dashed: MODE_DASHED[r.mode] }))} />
      </Card>
      <Card icon={BarChart3} title="Net grid exchange by mode" subtitle="+ export / − import">
        <TimeChart labels={labels} yName="MW" series={runs.map((r, i) => ({ name: MODE_LABEL[r.mode], data: series[i]!.exportMw.map((e, k) => e - series[i]!.importMw[k]), color: MODE_COLOR[r.mode], dashed: MODE_DASHED[r.mode] }))} />
      </Card>
      <Card icon={BarChart3} title="Return pumping by mode" className="lg:col-span-2">
        <TimeChart labels={labels} yName="MW" series={runs.map((r, i) => ({ name: MODE_LABEL[r.mode], data: series[i]!.pumpMw, color: MODE_COLOR[r.mode], dashed: MODE_DASHED[r.mode] }))} />
      </Card>
      <Card icon={Grid3x3} title="Hour × mode heatmaps" subtitle="Click a cell to move the shared timeline" className="lg:col-span-2">
        <div className="space-y-4">
          <div><div className="mb-1 text-[12px] font-medium text-ink">Net grid exchange (MW, + export / − import)</div>
            <ModeHeatmap modes={runs.map(r => r.mode)} values={series.map(s => s!.exportMw.map((e, k) => e - s!.importMw[k]))} unit="MW" diverging /></div>
          <div><div className="mb-1 text-[12px] font-medium text-ink">Return pumping (MW)</div>
            <ModeHeatmap modes={runs.map(r => r.mode)} values={series.map(s => s!.pumpMw)} unit="MW" /></div>
        </div>
      </Card>
      <Card icon={Scale} title="Water and energy balance verification" subtitle="Engine residuals per compared run" className="lg:col-span-2">
        <BalanceCheck modes={runs.map(r => r.mode)} steps={results.map(r => r.data ?? [])} />
      </Card>
    </div>
  );
}
