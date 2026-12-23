import { lazy, Suspense, useMemo, useState } from 'react';
import { Box, Brain, Cpu, FlaskConical, Gauge, LineChart, Network, Play, Square, Target, Waves } from 'lucide-react';
import { errorText } from '../../api.ts';
import { Badge, Button, Card, Empty, ErrorNote, KeyValues, Segmented, Skeleton, Stat, TABLE } from '../ui.tsx';
import {
  PROVENANCE, useAllocate, useCancelCase, useDecide, useGenerate, useHfCases, useHfFields, useHfModels, useHfResult, useHfStatus,
  useHillChart, useOptimise, useStudy, useSubmitCase, useTrain, useVerify, type HfCase, type HfModel, type Provenance, type Study,
} from './data.ts';
import { ColourBar, HillChartView, LinePlot, MeridionalView, PlaneView, type PlaneField } from './plots.tsx';

const Runner3D = lazy(() => import('./Runner3D.tsx').then(m => ({ default: m.Runner3D })));

type View = 'overview' | 'cases' | 'flow' | 'model' | 'hill' | 'optimise' | 'units';
const VIEWS: { id: View; label: string }[] = [
  { id: 'overview', label: 'Overview' }, { id: 'cases', label: 'CFD cases' }, { id: 'flow', label: 'Flow field' },
  { id: 'model', label: 'AI model' }, { id: 'hill', label: 'Hill chart' }, { id: 'optimise', label: 'Optimise' }, { id: 'units', label: 'Multi-unit' },
];
const MW = (w?: number | null) => (w == null || !Number.isFinite(w) ? '—' : `${(w / 1e6).toFixed(2)} MW`);
const PCT = (v?: number | null, d = 1) => (v == null || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)} %`);
const n2 = (v?: number | null, d = 2) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d));

export function Prov({ p }: { p: Provenance }) {
  const x = PROVENANCE[p] ?? PROVENANCE.illustrative;
  return <Badge tone={x.tone} title={x.title}>{x.label}</Badge>;
}

/** Phase 2 · HydroFlow Intelligence: OpenFOAM CFD of a synthetic Francis runner, GPR surrogate, constrained optimisation. */
export function HydroFlow() {
  const [view, setView] = useState<View>('overview');
  const [caseId, setCaseId] = useState<string>();
  const status = useHfStatus();
  const cases = useHfCases();
  const models = useHfModels();
  const accepted = (cases.data ?? []).filter(c => c.status === 'accepted');
  const selected = caseId ?? accepted.find(c => c.tag !== 'mesh_study')?.case_id;
  const model = models.data?.[0];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="HydroFlow view" value={view} options={VIEWS} onChange={setView} />
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {status.data && (status.data.worker_online
            ? <Badge tone="green" title={`queue ${status.data.worker?.queue ?? 0}`}><Cpu size={12} className="mr-1 inline" />CFD worker online</Badge>
            : <Badge tone="slate" title={status.data.worker_error ?? ''}>CFD worker offline · reference pack {status.data.reference_pack.available ? 'available' : 'empty'}</Badge>)}
          <Badge tone="amber" title="Geometry is a synthetic parametric runner sized from published correlations, not a manufacturer design">Synthetic runner HG-SYN-F1</Badge>
        </span>
      </div>
      {status.isError && <ErrorNote onRetry={() => status.refetch()}>{errorText(status.error)}</ErrorNote>}
      {view === 'overview' && <Overview />}
      {view === 'cases' && <Cases onOpen={id => { setCaseId(id); setView('flow'); }} />}
      {view === 'flow' && <FlowField caseId={selected} cases={accepted} onPick={setCaseId} />}
      {view === 'model' && <ModelStudio models={models.data ?? []} />}
      {view === 'hill' && (model ? <Hill model={model} cases={cases.data ?? []} /> : <Empty icon={Brain}>No surrogate model yet. Train one in AI model once enough CFD cases are accepted.</Empty>)}
      {view === 'optimise' && (model ? <Optimise model={model} cases={cases.data ?? []} /> : <Empty icon={Target}>Optimisation needs a trained surrogate.</Empty>)}
      {view === 'units' && (model ? <Units model={model} /> : <Empty icon={Network}>Multi-unit allocation needs a trained surrogate.</Empty>)}
    </div>
  );
}

function Overview() {
  const status = useHfStatus();
  const cap = status.data?.capabilities;
  if (status.isLoading) return <Skeleton className="h-48" />;
  const g = (cap?.geometry ?? {}) as Record<string, unknown> & { parameters?: Record<string, number>; not_included?: string[] };
  const p = g.parameters ?? {};
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card icon={Waves} title="What HydroFlow computes">
        <ul className="list-disc space-y-1.5 pl-5 text-[13px] text-ink-2">
          <li><b>CFD solved</b>: steady RANS (k-ω SST) of one rotating blade passage with OpenFOAM v2506, frozen-rotor MRF, periodic. Torque, head and efficiency come from the solved field; each case passes or fails recorded gates (torque/head stability, mass balance, Euler torque agreement).</li>
          <li><b>Surrogate predicted</b>: a Gaussian-process model trained only on accepted CFD cases, reporting uncertainty and refusing to predict outside its training support.</li>
          <li><b>Optimisation</b> searches the surrogate along the site head, compares with the engine's constant-efficiency dispatch, and can send the candidate back to CFD for independent verification.</li>
          <li>Recommendations are advisory. A person records the decision; nothing is actuated.</li>
        </ul>
      </Card>
      <Card icon={Box} title="Runner and duty (owner-approved synthetic assumptions)">
        {cap ? <KeyValues rows={[
          ['Speed', `${cap.duty.speed_rpm} rpm (${cap.duty.poles} poles, ${cap.duty.frequency_hz} Hz)`],
          ['Blades', String(p.blades ?? '—')],
          ['Specific speed n_s', n2(p.specific_speed_ns, 1)],
          ['Inlet diameter D1', p.r_inlet_crown ? `${(2 * p.r_inlet_crown).toFixed(3)} m` : '—'],
          ['Outlet diameter D3', p.r_outlet_band ? `${(2 * p.r_outlet_band).toFixed(3)} m` : '—'],
          ['Envelope', `Q ${cap.envelope.flow_m3_s.join('–')} m³/s · opening ${cap.envelope.opening.join('–')}`],
          ['Solver', cap.solver.distribution],
          ['Mesh levels (cells / passage)', Object.entries(cap.mesh_levels).map(([k, v]) => `L${k} ${v.toLocaleString()}`).join(' · ')],
          ['Geometry SHA-256', <code key="g" className="text-[11px]">{String(g.geometry_sha256 ?? '').slice(0, 16)}…</code>],
        ]} /> : <Empty>Capabilities appear when the worker or the reference pack is available.</Empty>}
        {g.not_included && <p className="mt-3 text-[12px] text-ink-3">Not modelled: {g.not_included.join('; ')}.</p>}
      </Card>
    </div>
  );
}

function Cases({ onOpen }: { onOpen: (id: string) => void }) {
  const cases = useHfCases();
  const status = useHfStatus();
  const submit = useSubmitCase(), cancel = useCancelCase(), generate = useGenerate();
  const [q, setQ] = useState(13), [o, setO] = useState(0.56), [mesh, setMesh] = useState(0);
  const online = !!status.data?.worker_online;
  const err = submit.error ?? cancel.error ?? generate.error;
  return (
    <div className="space-y-4">
      <Card icon={Play} title="Run a CFD case" subtitle="One case at a time (4 threads). Typical wall time on the coarse mesh: tens of minutes.">
        <div className="flex flex-wrap items-end gap-3 text-[13px]">
          <label className="flex flex-col gap-1">Discharge Q (m³/s)<input type="number" min={6} max={15} step={0.1} value={q} onChange={e => setQ(+e.target.value)} className="w-28 rounded border border-line bg-panel-2 px-2 py-1" /></label>
          <label className="flex flex-col gap-1">Guide-vane opening<input type="number" min={0.3} max={1} step={0.01} value={o} onChange={e => setO(+e.target.value)} className="w-28 rounded border border-line bg-panel-2 px-2 py-1" /></label>
          <label className="flex flex-col gap-1">Mesh level<select value={mesh} onChange={e => setMesh(+e.target.value)} className="rounded border border-line bg-panel-2 px-2 py-1">{[0, 1, 2].map(l => <option key={l} value={l}>L{l}</option>)}</select></label>
          <Button disabled={!online || submit.isPending} onClick={() => submit.mutate({ flow_m3_s: q, opening: o, mesh_level: mesh })}>Queue case</Button>
          <Button variant="outline" disabled={!online || generate.isPending} onClick={() => generate.mutate({ n: 8, skip: (cases.data ?? []).filter(c => c.tag === 'doe').length })}>Queue 8 DOE cases (Sobol)</Button>
          {!online && <span className="text-[12px] text-ink-3">Start the worker: <code>docker compose --profile hydroflow up -d hydroflow</code></span>}
        </div>
        {err && <p className="mt-2 text-[12px] text-crit">{errorText(err)}</p>}
      </Card>
      <Card icon={FlaskConical} title="Cases">
        {cases.isLoading ? <Skeleton className="h-40" /> : !(cases.data ?? []).length ? <Empty>No CFD cases yet.</Empty> : (
          <div className="overflow-x-auto"><table className={TABLE}>
            <thead><tr><th>Case</th><th>Tag</th><th>Q</th><th>Opening</th><th>Mesh</th><th>Status</th><th>H runner</th><th>P shaft</th><th>Runner eff.</th><th>Gates</th><th>Wall</th><th /></tr></thead>
            <tbody>{(cases.data ?? []).map(c => (
              <tr key={c.case_id}>
                <td><code className="text-[11px]">{c.case_id}</code> {c.status === 'accepted' && <Prov p={c.provenance} />}</td><td>{c.tag}</td>
                <td className="tabular-nums">{c.inputs.flow_m3_s.toFixed(2)}</td><td className="tabular-nums">{c.inputs.opening.toFixed(3)}</td><td>L{c.mesh_level}</td>
                <td><CaseStatus c={c} /></td>
                <td className="tabular-nums">{c.performance ? `${c.performance.runner_head_m.toFixed(2)} m` : '—'}</td>
                <td className="tabular-nums">{MW(c.performance?.shaft_power_w)}</td>
                <td className="tabular-nums">{PCT(c.performance?.runner_hydraulic_efficiency)}</td>
                <td>{c.gates ? `${Object.values(c.gates).filter(g => g.pass).length}/${Object.keys(c.gates).length}` : '—'}</td>
                <td className="tabular-nums">{c.wall_time_s ? `${Math.round(c.wall_time_s / 60)} min` : '—'}</td>
                <td className="whitespace-nowrap">
                  {(c.status === 'accepted' || c.status === 'rejected') && <Button variant="ghost" onClick={() => onOpen(c.case_id)}>Open</Button>}
                  {(c.status === 'queued' || c.status === 'running') && <Button variant="ghost" onClick={() => cancel.mutate(c.case_id)} aria-label="Cancel case"><Square size={12} /></Button>}
                </td>
              </tr>))}</tbody>
          </table></div>)}
        <p className="mt-2 text-[12px] text-ink-3">Rejected cases solved but failed a gate and are never used to train the surrogate. Failed cases are quarantined.</p>
      </Card>
    </div>
  );
}

function CaseStatus({ c }: { c: HfCase }) {
  const tone = c.status === 'accepted' ? 'green' : c.status === 'rejected' || c.status === 'failed' ? 'red' : c.status === 'cancelled' ? 'slate' : 'blue';
  return <span title={c.reason ?? ''}><Badge tone={tone}>{c.status}{c.status === 'running' && c.iteration ? ` · it ${c.iteration}` : ''}</Badge>{c.stage && c.status === 'running' ? <span className="ml-1 text-[11px] text-ink-3">{c.stage}</span> : null}</span>;
}

function FlowField({ caseId, cases, onPick }: { caseId?: string; cases: HfCase[]; onPick: (id: string) => void }) {
  const fields = useHfFields(caseId), result = useHfResult(caseId);
  const [span, setSpan] = useState(1), [field, setField] = useState<PlaneField>('p_pa'), [vectors, setVectors] = useState(true);
  const plane = fields.data?.planes[span];
  const range = useMemo<[number, number]>(() => {
    if (!plane) return [0, 1];
    const v = plane[field].flat().sort((a, b) => a - b);
    const lo = v[Math.floor(v.length * 0.02)], hi = v[Math.floor(v.length * 0.98)];
    if (field === 'p_pa') { const a = Math.max(Math.abs(lo), Math.abs(hi)); return [-a, a]; }
    return [lo, hi];
  }, [plane, field]);
  if (!caseId) return <Empty icon={Waves}>No accepted CFD case yet. Run one in CFD cases, or start the worker to load the reference pack.</Empty>;
  if (fields.isLoading) return <Skeleton className="h-80" />;
  if (fields.isError || !fields.data) return <ErrorNote>{errorText(fields.error)}</ErrorNote>;
  const f = fields.data, c = result.data;
  const pr = f.surface.blade_p_pa.flat(), pa = Math.max(...pr.map(Math.abs));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <label className="flex items-center gap-2">Case
          <select value={caseId} onChange={e => onPick(e.target.value)} className="rounded border border-line bg-panel-2 px-2 py-1">
            {cases.map(x => <option key={x.case_id} value={x.case_id}>{x.case_id} · Q {x.inputs.flow_m3_s.toFixed(1)} · o {x.inputs.opening.toFixed(2)} · L{x.mesh_level}</option>)}
          </select></label>
        <Prov p={(c?.provenance as Provenance) ?? 'cfd_solved'} />
        {c?.performance && <span className="text-ink-3">H {c.performance.runner_head_m.toFixed(2)} m · T {(c.performance.torque_n_m / 1e3).toFixed(1)} kN·m · P {MW(c.performance.shaft_power_w)} · η {PCT(c.performance.runner_hydraulic_efficiency)}</span>}
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card icon={Waves} title="Blade-to-blade plane" subtitle="Periodic single-passage solution, replicated for display"
          actions={<div className="flex gap-2">
            <Segmented label="Span" value={String(span)} onChange={v => setSpan(+v)} options={f.planes.map((p, i) => ({ id: String(i), label: `${Math.round(p.span * 100)} %` }))} />
            <Segmented label="Field" value={field} onChange={setField} options={[{ id: 'p_pa', label: 'p' }, { id: 'w_m_s', label: '|w|' }, { id: 'c_m_s', label: '|c|' }]} />
          </div>}>
          {plane && <PlaneView plane={plane} field={field} blades={f.surface.blades} vectors={vectors} range={range} />}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <ColourBar min={range[0] / (field === 'p_pa' ? 1e3 : 1)} max={range[1] / (field === 'p_pa' ? 1e3 : 1)} map={field === 'p_pa' ? 'div' : 'seq'}
              label={field === 'p_pa' ? 'static p rel. outlet (kPa)' : field === 'w_m_s' ? 'relative velocity (m/s)' : 'absolute velocity (m/s)'} fmt={v => v.toFixed(field === 'p_pa' ? 0 : 1)} />
            <label className="flex items-center gap-1 text-[12px] text-ink-3"><input type="checkbox" checked={vectors} onChange={e => setVectors(e.target.checked)} />relative-velocity vectors</label>
          </div>
          <p className="mt-1 text-[11px] text-ink-3">Conformal map: horizontal m′ = ∫dm/r, vertical θ (rad); angles are preserved and the blade pitch is 2π/Z. Colour range clipped to the 2–98 % percentiles.</p>
        </Card>
        <Card icon={Box} title="Runner (3D)" subtitle="Blade surface coloured by solved static pressure">
          <Suspense fallback={<Skeleton className="h-[380px]" />}><Runner3D surface={f.surface} range={[-pa, pa]} /></Suspense>
          <div className="mt-2"><ColourBar min={-pa / 1e3} max={pa / 1e3} map="div" label="static p rel. outlet (kPa)" /></div>
        </Card>
        <Card icon={LineChart} title="Blade loading" subtitle="Static pressure on both blade faces along the chord">
          <LinePlot xLabel="chord fraction (LE → TE)" yLabel="p (kPa)" series={f.loading.flatMap((l, i) => {
            const col = ['#60a5fa', '#a78bfa', '#f472b6'][i];
            return [{ name: `${Math.round(l.span * 100)} % PS`, x: l.chord, y: l.pressure_pa.map(v => v / 1e3), color: col },
              { name: `${Math.round(l.span * 100)} % SS`, x: l.chord, y: l.suction_pa.map(v => v / 1e3), color: col, dashed: true }];
          })} />
        </Card>
        <Card icon={Waves} title="Meridional view" subtitle="Circumferential average of the absolute velocity">
          {(() => { const v = f.meridional.c_m_s.flat(); return <>
            <MeridionalView r={f.meridional.r} z={f.meridional.z} v={f.meridional.c_m_s} range={[Math.min(...v), Math.max(...v)]} />
            <div className="mt-2"><ColourBar min={Math.min(...v)} max={Math.max(...v)} label="|c| (m/s)" fmt={x => x.toFixed(1)} /></div></>; })()}
        </Card>
        {c && <Card icon={Gauge} title="Convergence and checks" className="xl:col-span-2">
          <div className="grid gap-4 lg:grid-cols-2">
            <LinePlot xLabel="iteration" yLabel="torque (kN·m, per passage ×Z)" series={[{ name: 'torque', x: c.history.iteration, y: c.history.torque_n_m.map(v => v / 1e3), color: '#22c55e' }]} />
            <LinePlot log xLabel="iteration" yLabel="initial residual" series={Object.entries(c.residuals).map(([k, v], i) => ({
              name: k, x: v.map(p => p[0]), y: v.map(p => p[1]), color: ['#60a5fa', '#f59e0b', '#a78bfa', '#f472b6', '#22d3ee', '#22c55e'][i % 6] }))} />
          </div>
          <div className="mt-3 overflow-x-auto"><table className={TABLE}><thead><tr><th>Gate</th><th>Value</th><th>Target</th><th>Result</th></tr></thead>
            <tbody>{Object.entries(c.convergence?.gates ?? c.gates ?? {}).map(([k, g]) => (
              <tr key={k}><td>{k.replace(/_/g, ' ')}</td><td className="tabular-nums">{g.value == null ? '—' : g.value.toExponential(2)}</td><td className="tabular-nums">{String(g.target)}</td>
                <td><Badge tone={g.pass ? 'green' : 'red'}>{g.pass ? 'pass' : 'fail'}</Badge></td></tr>))}</tbody></table></div>
          {c.cavitation_screening && <p className="mt-2 text-[12px] text-ink-3">Cavitation screening (pressure-based, synthetic tailwater and submergence): minimum-pressure margin above vapour pressure {(c.cavitation_screening.margin_pa / 1e3).toFixed(1)} kPa{c.cavitation_screening.below_vapour_pressure ? ' — below vapour pressure: cavitation likely' : ''}. This is a screening indicator, not a cavitation simulation.</p>}
        </Card>}
      </div>
    </div>
  );
}

function ModelStudio({ models }: { models: HfModel[] }) {
  const train = useTrain();
  const status = useHfStatus();
  const m = models[0];
  const t = m?.metrics as undefined | { test?: Record<string, number> & { interval_90_coverage?: Record<string, number> }; validation?: Record<string, number>;
    baseline_test?: Record<string, number | string>; n_train?: number; n_validation?: number; n_test?: number; inference_latency_ms?: number };
  return (
    <div className="space-y-4">
      <Card icon={Brain} title="Surrogate model" actions={<Button disabled={!status.data?.worker_online || train.isPending} onClick={() => train.mutate()}>Train on accepted DOE cases</Button>}>
        {train.error && <p className="mb-2 text-[12px] text-crit">{errorText(train.error)}</p>}
        {!m ? <Empty>No model trained yet.</Empty> : (<>
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <code className="text-[11px]">{m.model_id}</code><Prov p={m.provenance} />
            <Badge tone={m.deployable ? 'green' : 'amber'} title="Deployable only if every predeclared test target is met">{m.deployable ? 'meets predeclared targets' : 'exploratory: targets not met'}</Badge>
            <span className="text-ink-3">{m.kind} · inputs {m.features.join(', ')} · fixed speed {m.fixed_speed_rpm} rpm</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="η MAE (test)" value={`${n2(t?.test?.efficiency_mae_pp)} pp`} hint={`target ≤ ${m.targets_declared.efficiency_mae_pp} pp · max ${n2(t?.test?.efficiency_max_err_pp)} pp`} tone={(t?.test?.efficiency_mae_pp ?? 9) <= m.targets_declared.efficiency_mae_pp ? 'good' : 'warn'} />
            <Stat label="Power error (test)" value={PCT(t?.test?.power_mean_rel_error, 2)} hint={`target ≤ ${PCT(m.targets_declared.power_rel_error, 0)}`} tone={(t?.test?.power_mean_rel_error ?? 9) <= m.targets_declared.power_rel_error ? 'good' : 'warn'} />
            <Stat label="Torque error (test)" value={PCT(t?.test?.torque_mean_rel_error, 2)} hint={`target ≤ ${PCT(m.targets_declared.torque_rel_error, 0)}`} tone={(t?.test?.torque_mean_rel_error ?? 9) <= m.targets_declared.torque_rel_error ? 'good' : 'warn'} />
            <Stat label="Baseline η MAE" value={`${n2(t?.baseline_test?.efficiency_mae_pp as number)} pp`} hint="piecewise-linear interpolation, same split" />
          </div>
          <KeyValues rows={[
            ['Split (region groups)', `train ${t?.n_train ?? '—'} · validation ${t?.n_validation ?? '—'} · test ${t?.n_test ?? '—'} (k-means regions, never random rows)`],
            ['90 % interval coverage (test)', t?.test?.interval_90_coverage ? Object.entries(t.test.interval_90_coverage).map(([k, v]) => `${k.replace(/_/g, ' ')} ${PCT(v, 0)}`).join(' · ') : '—'],
            ['Out-of-distribution rule', String((m.ood as { rule?: string }).rule ?? '—')],
            ['Inference latency', t?.inference_latency_ms ? `${t.inference_latency_ms.toFixed(2)} ms / point` : '—'],
            ['Geometry SHA-256', <code key="g" className="text-[11px]">{m.geometry_sha256.slice(0, 16)}…</code>],
          ]} />
          <p className="mt-2 text-[12px] text-ink-3">Targets were declared before training and are not adjusted afterwards. With a small CFD dataset, the test split is small; treat the metrics as indicative.</p>
        </>)}
      </Card>
    </div>
  );
}

function Hill({ model, cases }: { model: HfModel; cases: HfCase[] }) {
  const hill = useHillChart(model.model_id);
  const status = useHfStatus();
  const [unit, setUnit] = useState(false);
  const p = (status.data?.capabilities?.geometry as { parameters?: Record<string, number> } | undefined)?.parameters;
  const D = p?.r_outlet_band ? 2 * p.r_outlet_band : 1.395;
  if (hill.isLoading) return <Skeleton className="h-96" />;
  if (!hill.data) return <ErrorNote>{errorText(hill.error)}</ErrorNote>;
  return (
    <Card icon={Gauge} title="Hill chart" subtitle="Surrogate prediction over the trained envelope; white circles are CFD-solved points"
      actions={<Segmented label="Axes" value={unit ? 'unit' : 'qo'} onChange={v => setUnit(v === 'unit')} options={[{ id: 'qo', label: 'Q · opening' }, { id: 'unit', label: 'Q11 · n11' }]} />}>
      <div className="mb-2 flex gap-2"><Prov p={hill.data.provenance} /><Badge tone="slate">model {model.model_id}</Badge></div>
      <HillChartView hill={hill.data} cases={cases} unitAxes={unit} diameter={D} speed={status.data?.capabilities?.duty.speed_rpm ?? 375} />
    </Card>
  );
}

function Optimise({ model, cases }: { model: HfModel; cases: HfCase[] }) {
  const [head, setHead] = useState(48), [objective, setObjective] = useState('max_efficiency'), [target, setTarget] = useState(5);
  const [studyId, setStudyId] = useState<string>();
  const run = useOptimise();
  const study = useStudy(studyId);
  const hill = useHillChart(model.model_id);
  const status = useHfStatus();
  const s = study.data ?? run.data;
  return (
    <div className="space-y-4">
      <Card icon={Target} title="Operating-point optimisation (single unit, steady state)">
        <div className="flex flex-wrap items-end gap-3 text-[13px]">
          <label className="flex flex-col gap-1">Runner head (m)<input type="number" min={20} max={90} step={0.5} value={head} onChange={e => setHead(+e.target.value)} className="w-24 rounded border border-line bg-panel-2 px-2 py-1" /></label>
          <label className="flex flex-col gap-1">Objective<select value={objective} onChange={e => setObjective(e.target.value)} className="rounded border border-line bg-panel-2 px-2 py-1">
            <option value="max_efficiency">Maximum efficiency</option><option value="max_power">Maximum power</option>
            <option value="min_water_for_power">Least water for a power target</option><option value="balanced">Balanced (power + efficiency)</option></select></label>
          {objective === 'min_water_for_power' && <label className="flex flex-col gap-1">Power target (MW)<input type="number" min={1} max={6} step={0.1} value={target} onChange={e => setTarget(+e.target.value)} className="w-24 rounded border border-line bg-panel-2 px-2 py-1" /></label>}
          <Button disabled={!status.data?.worker_online || run.isPending} onClick={() => run.mutate({ model_id: model.model_id, head_m: head, objective,
            power_target_w: objective === 'min_water_for_power' ? target * 1e6 : null }, { onSuccess: r => setStudyId(r.study_id) })}>Optimise</Button>
        </div>
        {run.error && <p className="mt-2 text-[12px] text-crit">{errorText(run.error)}</p>}
        <p className="mt-2 text-[12px] text-ink-3">Constraints: inside the trained envelope and support, electrical output ≤ 6 MW rating, cavitation-margin lower bound &gt; 0. Generator efficiency 0.96 (registry). Head is treated as given; penstock loss coupling is in Multi-unit.</p>
      </Card>
      {s && <StudyResult s={s} />}
      {s?.result.candidate && hill.data && <Card icon={Gauge} title="Candidate on the hill chart">
        <HillChartView hill={hill.data} cases={cases} candidate={s.result.candidate} baseline={s.result.baseline} unitAxes={false} diameter={1.395} speed={375} />
      </Card>}
    </div>
  );
}

function StudyResult({ s }: { s: Study }) {
  const verify = useVerify(), decide = useDecide();
  const [note, setNote] = useState('');
  const c = s.result.candidate, b = s.result.baseline, d = s.result.delta;
  const v = s.verification;
  return (
    <Card icon={Target} title={`Study ${s.study_id}`} subtitle={String(s.result.status ?? '')}>
      {s.model_note && <p className="mb-2 rounded border border-warn/40 bg-warn/10 px-2 py-1 text-[12px] text-warn">{s.model_note}</p>}
      {!c ? <Empty>No feasible operating point at this head inside the trained envelope and constraints.</Empty> : (<>
        <div className="overflow-x-auto"><table className={TABLE}>
          <thead><tr><th /><th>Q (m³/s)</th><th>Opening</th><th>Runner eff.</th><th>P electrical</th><th>Water per MWh</th><th>Cavitation margin</th><th>Source</th></tr></thead>
          <tbody>{[['Candidate', c], ['Engine baseline', b]].map(([name, p]) => p && typeof p === 'object' ? (
            <tr key={name as string}><td>{name as string}</td><td className="tabular-nums">{p.flow_m3_s.toFixed(2)}</td><td className="tabular-nums">{p.opening.toFixed(3)}</td>
              <td className="tabular-nums">{PCT(p.runner_efficiency)} ± {PCT(1.645 * p.runner_efficiency_sd)}</td><td className="tabular-nums">{MW(p.electrical_power_w)}</td>
              <td className="tabular-nums">{p.electrical_power_w ? `${(p.flow_m3_s / p.electrical_power_w * 3.6e9).toFixed(0)} m³` : '—'}</td>
              <td className="tabular-nums">{(p.cavitation_margin_pa / 1e3).toFixed(1)} kPa</td><td><Prov p="surrogate_predicted" /></td></tr>) : null)}</tbody>
        </table></div>
        {d && <p className="mt-2 text-[13px] text-ink-2">Difference vs baseline (both surrogate predicted, ± 1 σ {d.uncertainty_power_kw_1sd?.toFixed(0)} kW): power {d.electrical_power_kw >= 0 ? '+' : ''}{d.electrical_power_kw.toFixed(0)} kW · efficiency {d.runner_efficiency_pp >= 0 ? '+' : ''}{d.runner_efficiency_pp.toFixed(2)} pp · water per MWh {d.water_per_mwh_m3 >= 0 ? '+' : ''}{d.water_per_mwh_m3.toFixed(0)} m³. Differences inside the uncertainty are not a demonstrated gain.</p>}
        <p className="mt-1 text-[12px] text-ink-3">{String(s.result.baseline_definition ?? '')}</p>
        <div className="mt-3 rounded-md border border-line bg-panel-2 p-3 text-[13px]">
          <div className="flex flex-wrap items-center gap-2"><b>Independent CFD verification</b>
            {!v ? <Button variant="outline" disabled={verify.isPending} onClick={() => verify.mutate(s.study_id)}>Verify candidate with CFD</Button>
              : <><code className="text-[11px]">{v.case_id}</code><Badge tone={v.verdict ? (v.within_prediction_interval_90 ? 'green' : 'red') : 'blue'}>{v.verdict ?? v.status ?? 'queued'}</Badge></>}
          </div>
          {v?.error && <p className="mt-1 text-ink-2">CFD solved η {PCT(v.solved?.runner_efficiency)} vs predicted {PCT(v.predicted?.runner_efficiency)} (error {v.error.efficiency_pp.toFixed(2)} pp); power error {PCT(v.error.power_rel, 2)}.</p>}
          {verify.error && <p className="mt-1 text-crit">{errorText(verify.error)}</p>}
        </div>
        <div className="mt-3 rounded-md border border-line p-3 text-[13px]">
          <b>Human decision</b> <span className="text-ink-3">(advisory; HydroFlow never actuates equipment)</span>
          {s.decision ? <p className="mt-1">{s.decision.replace(/_/g, ' ')} by {s.decided_by ?? 'unknown'}: {s.decision_note}</p> : (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input value={note} onChange={e => setNote(e.target.value)} placeholder="Reason (required)" className="min-w-[260px] flex-1 rounded border border-line bg-panel-2 px-2 py-1" />
              <Button disabled={note.trim().length < 3 || decide.isPending} onClick={() => decide.mutate({ id: s.study_id, decision: 'accepted_for_review', note })}>Accept for engineering review</Button>
              <Button variant="outline" disabled={note.trim().length < 3 || decide.isPending} onClick={() => decide.mutate({ id: s.study_id, decision: 'rejected', note })}>Reject</Button>
            </div>)}
          {decide.error && <p className="mt-1 text-crit">{errorText(decide.error)}</p>}
        </div>
      </>)}
    </Card>
  );
}

function Units({ model }: { model: HfModel }) {
  const [head, setHead] = useState(50), [n, setN] = useState(2), [objective, setObjective] = useState('max_power'), [qt, setQt] = useState(24);
  const run = useAllocate();
  const status = useHfStatus();
  const r = run.data?.result as undefined | { status: string; best?: Alloc; equal_split_same_units?: Alloc | null; by_unit_count?: Record<string, Alloc | null>; assumptions?: string[] };
  return (
    <div className="space-y-4">
      <Card icon={Network} title="Multi-unit allocation" subtitle="Identical units sharing one penstock (engine loss model); steady state">
        <div className="flex flex-wrap items-end gap-3 text-[13px]">
          <label className="flex flex-col gap-1">Gross head (m)<input type="number" min={20} max={90} step={0.5} value={head} onChange={e => setHead(+e.target.value)} className="w-24 rounded border border-line bg-panel-2 px-2 py-1" /></label>
          <label className="flex flex-col gap-1">Units available<input type="number" min={1} max={4} value={n} onChange={e => setN(+e.target.value)} className="w-20 rounded border border-line bg-panel-2 px-2 py-1" /></label>
          <label className="flex flex-col gap-1">Objective<select value={objective} onChange={e => setObjective(e.target.value)} className="rounded border border-line bg-panel-2 px-2 py-1">
            <option value="max_power">Maximum power within available water</option><option value="min_water_for_power">Least water</option></select></label>
          <label className="flex flex-col gap-1">Water available (m³/s)<input type="number" min={6} max={60} step={0.5} value={qt} onChange={e => setQt(+e.target.value)} className="w-24 rounded border border-line bg-panel-2 px-2 py-1" /></label>
          <Button disabled={!status.data?.worker_online || run.isPending} onClick={() => run.mutate({ model_id: model.model_id, gross_head_m: head, units_available: n, objective, total_flow_m3_s: qt })}>Allocate</Button>
        </div>
        {run.error && <p className="mt-2 text-[12px] text-crit">{errorText(run.error)}</p>}
      </Card>
      {r && <Card icon={Network} title={r.status}>
        {r.best ? <div className="overflow-x-auto"><table className={TABLE}>
          <thead><tr><th /><th>Units</th><th>Unit flows (m³/s)</th><th>Openings</th><th>Unit η</th><th>Net head</th><th>Total Q</th><th>P electrical</th><th>Water per MWh</th></tr></thead>
          <tbody>
            <AllocRow name="Recommended" a={r.best} />
            {r.equal_split_same_units && <AllocRow name="Equal split (same units, same water)" a={r.equal_split_same_units} />}
            {Object.entries(r.by_unit_count ?? {}).map(([k, a]) => a && <AllocRow key={k} name={`Best water use with ${k} unit(s)`} a={a} />)}
          </tbody></table></div> : <Empty>No feasible allocation.</Empty>}
        <p className="mt-2 text-[12px] text-ink-3">Surrogate predicted. Assumptions: {(r.assumptions ?? []).join('; ')}.</p>
      </Card>}
    </div>
  );
}
type Alloc = { units_running: number; unit_flows_m3_s: number[]; unit_openings: number[]; unit_runner_efficiency: number[]; net_head_m: number; total_flow_m3_s: number; electrical_power_w: number };
const AllocRow = ({ name, a }: { name: string; a: Alloc }) => (
  <tr><td>{name}</td><td>{a.units_running}</td><td className="tabular-nums">{a.unit_flows_m3_s.map(q => q.toFixed(2)).join(' / ')}</td>
    <td className="tabular-nums">{a.unit_openings.map(o => o.toFixed(2)).join(' / ')}</td><td className="tabular-nums">{a.unit_runner_efficiency.map(e => PCT(e)).join(' / ')}</td>
    <td className="tabular-nums">{a.net_head_m.toFixed(2)} m</td><td className="tabular-nums">{a.total_flow_m3_s.toFixed(2)}</td><td className="tabular-nums">{MW(a.electrical_power_w)}</td>
    <td className="tabular-nums">{(a.total_flow_m3_s / a.electrical_power_w * 3.6e9).toFixed(0)} m³</td></tr>
);
