import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, Plus } from 'lucide-react';
import { errorText, useCreateRun, useRuns, useScenarios, useSteps } from '../api.ts';
import { useApp } from '../store.ts';
import { istLabel, MODE_LABEL } from '../lib/format.ts';
import type { Mode } from '../lib/types.ts';

const MODES: Mode[] = ['water_priority', 'grid_priority', 'hybrid', 'manual'];

/** Run selector, new-run form and the shared step timeline used by every screen. */
export function RunBar() {
  const { runId, setRun } = useApp();
  const runs = useRuns();
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!runId && runs.data?.length) setRun(runs.data[0].simulation_run_id); }, [runId, runs.data, setRun]);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select className="max-w-md rounded-md border border-slate-300 bg-white px-2 py-1 text-sm" value={runId ?? ''}
        onChange={e => setRun(e.target.value || undefined)} aria-label="Simulation run">
        {!runs.data?.length && <option value="">No runs yet</option>}
        {runs.data?.map(r => (
          <option key={r.simulation_run_id} value={r.simulation_run_id}>
            {r.scenario_id} · {MODE_LABEL[r.dispatch_mode]}{r.manual_pump_fraction != null ? ` ${Math.round(r.manual_pump_fraction * 100)}%` : ''} · {istLabel(r.start_utc)} · {r.duration_hours} h
          </option>
        ))}
      </select>
      <button className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1 text-sm font-medium text-white hover:bg-blue-700" onClick={() => setOpen(!open)}>
        <Plus size={14} /> New run
      </button>
      {open && <NewRunForm onDone={() => setOpen(false)} />}
    </div>
  );
}

function NewRunForm({ onDone }: { onDone: () => void }) {
  const scenarios = useScenarios();
  const create = useCreateRun();
  const setRun = useApp(s => s.setRun);
  const [scenarioId, setScenarioId] = useState('SCN-004');
  const [mode, setMode] = useState<Mode>('water_priority');
  const [hours, setHours] = useState(48);
  const [fraction, setFraction] = useState(0.5);
  const scenario = scenarios.data?.find(s => s.scenario_id === scenarioId);
  const submit = async () => {
    if (!scenario) return;
    const result = await create.mutateAsync({ schema_version: '1.0.0', scenario_id: scenario.scenario_id, dispatch_mode: mode,
      duration_hours: hours, start_utc: scenario.default_start_utc, ...(mode === 'manual' ? { manual_pump_fraction: fraction } : {}) });
    setRun(result.run.simulation_run_id);
    onDone();
  };
  return (
    <div className="absolute right-4 top-14 z-20 w-96 rounded-xl border border-slate-200 bg-white p-4 shadow-lg">
      <h4 className="mb-3 text-sm font-semibold">Run a synthetic scenario</h4>
      <label className="mb-2 block text-xs text-slate-600">Scenario
        <select className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1 text-sm" value={scenarioId} onChange={e => setScenarioId(e.target.value)}>
          {scenarios.data?.map(s => <option key={s.scenario_id} value={s.scenario_id}>{s.scenario_id} · {s.name}{s.mandatory ? ' (mandatory)' : ''}</option>)}
        </select>
      </label>
      {scenario && <p className="mb-2 text-xs text-slate-500">{scenario.expected_behaviour} Start {istLabel(scenario.default_start_utc)}.</p>}
      <div className="mb-2 grid grid-cols-2 gap-2">
        <label className="text-xs text-slate-600">Dispatch mode
          <select className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1 text-sm" value={mode} onChange={e => setMode(e.target.value as Mode)}>
            {MODES.map(m => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-600">Duration
          <select className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1 text-sm" value={hours} onChange={e => setHours(Number(e.target.value))}>
            {[24, 48, 72].map(h => <option key={h} value={h}>{h} h</option>)}
          </select>
        </label>
      </div>
      {mode === 'manual' && (
        <label className="mb-2 block text-xs text-slate-600">Requested pump fraction: {Math.round(fraction * 100)}% of 10 MW (engine limits still apply)
          <input type="range" min={0} max={1} step={0.05} value={fraction} onChange={e => setFraction(Number(e.target.value))} className="w-full" />
        </label>
      )}
      {create.isError && <p className="mb-2 text-xs text-red-700">{errorText(create.error)}</p>}
      <div className="flex justify-end gap-2">
        <button className="rounded-md px-3 py-1 text-sm text-slate-600 hover:bg-slate-100" onClick={onDone}>Cancel</button>
        <button className="rounded-md bg-blue-600 px-3 py-1 text-sm font-medium text-white disabled:opacity-50" disabled={!scenario || create.isPending} onClick={submit}>
          {create.isPending ? 'Simulating…' : 'Run and persist'}
        </button>
      </div>
    </div>
  );
}

export function StepTimeline() {
  const { runId, step, setStep, playing, setPlaying } = useApp();
  const steps = useSteps(runId);
  const count = steps.data?.length ?? 0;
  useEffect(() => {
    if (!playing || !count) return;
    const timer = setInterval(() => {
      const current = useApp.getState().step;
      if (current >= count - 1) setPlaying(false); else setStep(current + 1);
    }, 600);
    return () => clearInterval(timer);
  }, [playing, count, setStep, setPlaying]);
  const label = useMemo(() => {
    const s = steps.data?.[step];
    return s ? `${istLabel(s.timestamp_utc)} → ${istLabel(s.interval_end_utc)}` : '';
  }, [steps.data, step]);
  if (!count) return null;
  return (
    <div className="flex items-center gap-3 border-t border-slate-200 bg-white px-4 py-2">
      <button aria-label="Previous hour" onClick={() => setStep(Math.max(0, step - 1))}><ChevronLeft size={18} /></button>
      <button aria-label={playing ? 'Pause' : 'Play'} className="rounded-full bg-slate-900 p-1.5 text-white" onClick={() => {
        if (step >= count - 1) setStep(0);
        setPlaying(!playing);
      }}>{playing ? <Pause size={14} /> : <Play size={14} />}</button>
      <button aria-label="Next hour" onClick={() => setStep(Math.min(count - 1, step + 1))}><ChevronRight size={18} /></button>
      <input type="range" min={0} max={count - 1} value={Math.min(step, count - 1)} onChange={e => setStep(Number(e.target.value))} className="flex-1" aria-label="Simulation hour" />
      <span className="w-80 text-right text-xs tabular-nums text-slate-600">Hour {step + 1}/{count} · {label}</span>
    </div>
  );
}
