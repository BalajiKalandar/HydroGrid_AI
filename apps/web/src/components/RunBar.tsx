import { useEffect, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useSession } from './Auth.tsx';
import { deleteRun, errorText, useCreateRun, usePlantRatings, useRuns, useScenarios } from '../api.ts';
import { useApp } from '../store.ts';
import { EVENT_CATALOG, eventLabel, eventProblems, LEAK_MAX_M3_S, MAX_CUSTOM_EVENTS, newEvent, withType, type CustomEvent, type EventType } from '../lib/customEvents.ts';
import { istLabel, MODE_LABEL } from '../lib/format.ts';
import { MODE_COLOR } from '../lib/palette.ts';
import type { Mode } from '../lib/types.ts';
import { Button } from './ui.tsx';

const MODES: Mode[] = ['water_priority', 'grid_priority', 'hybrid', 'manual'];

/** Run selector, new-run form and the shared step timeline used by every screen. */
export function RunBar() {
  const { runId, setRun } = useApp();
  const runs = useRuns();
  const [open, setOpen] = useState(false);
  const session = useSession();
  const client = useQueryClient();
  useEffect(() => { if (!runId && runs.data?.length) setRun(runs.data[0].simulation_run_id); }, [runId, runs.data, setRun]);
  const current = runs.data?.find(r => r.simulation_run_id === runId);
  return (
    <div className="flex items-center gap-2">
      
      <div className="relative flex items-center">
        {current && <span className="pointer-events-none absolute left-2 h-2 w-2 rounded-full" style={{ background: MODE_COLOR[current.dispatch_mode] }} aria-hidden />}
        <select className="max-w-[17rem] py-1.5 pl-6 pr-2 text-[13px]" value={runId ?? ''}
          onChange={e => setRun(e.target.value || undefined)} aria-label="Simulation run">
          {!runs.data?.length && <option value="">No runs yet</option>}
          {runs.data?.map(r => (
            <option key={r.simulation_run_id} value={r.simulation_run_id}>
              {r.scenario_id} · {MODE_LABEL[r.dispatch_mode]}{r.manual_pump_fraction != null ? ` ${Math.round(r.manual_pump_fraction * 100)}%` : ''} · {istLabel(r.start_utc)} · {r.duration_hours} h{r.ac_load_flow ? ' · AC' : ''}{r.hydraulic_network ? ' · hydraulic' : ''}{r.custom_events ? ` · +${r.custom_events} what-if` : ''}
            </option>
          ))}
        </select>
      </div>
      {current && (!session || session.role === 'operator') && (
        <button className="rounded p-1.5 text-ink-3 hover:bg-panel-3 hover:text-red-300" aria-label="Delete selected run" title="Delete this run (not allowed while a saved comparison uses it)"
          onClick={async () => {
            if (!window.confirm(`Delete run ${current.scenario_name} · ${MODE_LABEL[current.dispatch_mode]}? Steps, observations, alarms and acknowledgements go with it.`)) return;
            try { await deleteRun(current.simulation_run_id); setRun(undefined); await client.invalidateQueries({ queryKey: ['runs'] }); }
            catch (err) { window.alert(errorText(err)); }
          }}><Trash2 size={14} /></button>)}
      <Button className="shrink-0 whitespace-nowrap" onClick={() => setOpen(!open)}><Plus size={14} /> New run</Button>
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
  const ratings = usePlantRatings();
  const [ac, setAc] = useState(false);
  const [hyd, setHyd] = useState(false);
  const [events, setEvents] = useState<CustomEvent[]>([]);
  const scenario = scenarios.data?.find(s => s.scenario_id === scenarioId);
  const problems = eventProblems(events, hours, (scenario?.physical_events ?? []) as CustomEvent[]);
  const submit = async () => {
    if (!scenario || problems.length) return;
    const result = await create.mutateAsync({ schema_version: '1.0.0', scenario_id: scenario.scenario_id, dispatch_mode: mode,
      duration_hours: hours, start_utc: scenario.default_start_utc, ...(mode === 'manual' ? { manual_pump_fraction: fraction } : {}), ...(ac ? { ac_load_flow: true } : {}), ...(hyd ? { hydraulic_network: true } : {}),
      ...(events.length ? { extra_events: events } : {}) });
    setRun(result.run.simulation_run_id);
    onDone();
  };
  const field = 'mt-1 w-full px-2 py-1.5 text-[13px]';
  return (
    <div className="absolute right-4 top-14 z-40 max-h-[calc(100vh-5rem)] w-[440px] overflow-y-auto rounded-lg border border-line-strong bg-panel-2 p-4 shadow-2xl shadow-black/50">
      <div className="mb-3 flex items-center justify-between">
        <h4 className="text-sm font-semibold text-ink">Run a synthetic scenario</h4>
        <button className="text-ink-3 hover:text-ink" onClick={onDone} aria-label="Close"><X size={16} /></button>
      </div>
      <label className="mb-2 block text-xs text-ink-2">Scenario
        <select className={field} value={scenarioId} onChange={e => setScenarioId(e.target.value)}>
          {scenarios.data?.map(s => <option key={s.scenario_id} value={s.scenario_id}>{s.scenario_id} · {s.name}{s.mandatory ? ' (mandatory)' : ''}</option>)}
        </select>
      </label>
      {scenario && <p className="mb-3 rounded-md bg-panel px-2 py-1.5 text-xs text-ink-3">{scenario.expected_behaviour} Start {istLabel(scenario.default_start_utc)}.</p>}
      <div className="mb-2 grid grid-cols-2 gap-2">
        <label className="text-xs text-ink-2">Dispatch mode
          <select className={field} value={mode} onChange={e => setMode(e.target.value as Mode)}>
            {MODES.map(m => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
          </select>
        </label>
        <label className="text-xs text-ink-2">Duration
          <select className={field} value={hours} onChange={e => setHours(Number(e.target.value))}>
            {[24, 48, 72].map(h => <option key={h} value={h}>{h} h</option>)}
          </select>
        </label>
      </div>
      {mode === 'manual' && (
        <label className="mb-2 block text-xs text-ink-2">Requested pump fraction: <b className="text-ink">{Math.round(fraction * 100)}%</b> {ratings.pumpCapacityW ? `of ${(ratings.pumpCapacityW / 1e6).toFixed(1)} MW ` : ''}(engine limits still apply)
          <input type="range" min={0} max={1} step={0.05} value={fraction} onChange={e => setFraction(Number(e.target.value))} className="w-full" />
        </label>
      )}
      <label className="mb-2 flex items-start gap-2 text-xs text-ink-2">
        <input type="checkbox" className="mt-0.5" checked={ac} onChange={e => setAc(e.target.checked)} />
        <span>AC load-flow verification <span className="text-ink-3">(voltages and branch loading on the provisional network; reports breaches, does not change dispatch)</span></span>
      </label>
      <label className="mb-2 flex items-start gap-2 text-xs text-ink-2">
        <input type="checkbox" className="mt-0.5" checked={hyd} onChange={e => setHyd(e.target.checked)} />
        <span>Hydraulic network verification <span className="text-ink-3">(service pressures and pumping lift on the provisional water network; reports breaches, does not change supply)</span></span>
      </label>
      <EventBuilder events={events} setEvents={setEvents} hours={hours} />
      {problems.map(p => <p key={p} className="mb-1 text-xs text-red-300">{p}</p>)}
      {create.isError && <p className="mb-2 text-xs text-red-300">{errorText(create.error)}</p>}
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
        <Button disabled={!scenario || create.isPending || problems.length > 0} onClick={submit}>{create.isPending ? 'Simulating…' : 'Run and persist'}</Button>
      </div>
    </div>
  );
}

/** What-if events added on top of the scenario's own; the engine re-validates every one. */
export function EventBuilder({ events, setEvents, hours }: { events: CustomEvent[]; setEvents: (e: CustomEvent[]) => void; hours: number }) {
  const set = (i: number, e: CustomEvent) => setEvents(events.map((x, j) => (j === i ? e : x)));
  const num = 'w-full px-1.5 py-1 text-[13px] tabular-nums';
  return (
    <fieldset className="mb-2 rounded-md border border-line p-2">
      <legend className="px-1 text-xs text-ink-2">What-if events <span className="text-ink-3">(added to the scenario; synthetic)</span></legend>
      {events.map((e, i) => (
        <div key={i} className="mb-2 rounded bg-panel p-2" aria-label={`Custom event ${i + 1}: ${eventLabel(e)}`}>
          <div className="mb-1 flex items-center gap-1.5">
            <select className="flex-1 px-1.5 py-1 text-[13px]" value={e.event_type} aria-label={`Event ${i + 1} type`}
              onChange={x => set(i, withType(e, x.target.value as EventType))}>
              {Object.entries(EVENT_CATALOG).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
            <select className="w-24 px-1.5 py-1 text-[13px]" value={e.target_asset_code} aria-label={`Event ${i + 1} asset`}
              onChange={x => set(i, { ...e, target_asset_code: x.target.value })}>
              {EVENT_CATALOG[e.event_type].targets.map(t => <option key={t} value={t}>{t.slice(9)}</option>)}
            </select>
            <button className="rounded p-1 text-ink-3 hover:bg-panel-3 hover:text-ink" aria-label={`Remove event ${i + 1}`}
              onClick={() => setEvents(events.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
          </div>
          <div className="grid grid-cols-3 gap-1.5 text-[11px] text-ink-3">
            <label>From hour<input type="number" min={1} max={hours} className={num} value={e.start_offset_h + 1}
              onChange={x => set(i, { ...e, start_offset_h: Math.trunc(Number(x.target.value)) - 1 })} /></label>
            <label>Duration h<input type="number" min={1} max={72} className={num} value={e.duration_h}
              onChange={x => set(i, { ...e, duration_h: Math.trunc(Number(x.target.value)) })} /></label>
            {EVENT_CATALOG[e.event_type].leak && <label>Leak m³/s<input type="number" min={0.001} max={LEAK_MAX_M3_S} step={0.005} className={num}
              value={e.parameters.leak_m3_s} onChange={x => set(i, { ...e, parameters: { leak_m3_s: Number(x.target.value) } })} /></label>}
          </div>
        </div>
      ))}
      <Button variant="ghost" disabled={events.length >= MAX_CUSTOM_EVENTS} onClick={() => setEvents([...events, newEvent()])}>
        <Plus size={14} /> Add event{events.length ? ` (${events.length}/${MAX_CUSTOM_EVENTS})` : ''}
      </Button>
    </fieldset>
  );
}
