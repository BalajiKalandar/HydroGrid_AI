/**
 * U9 presentation (jury) mode. A guided tour over REAL persisted runs of the active project: each chapter picks a run of
 * the matching scenario, moves the shared timeline to an hour chosen from that run's own data (or detector evidence),
 * opens the relevant screen and states the computed values. If a run does not exist, the chapter says so; nothing is
 * simulated, staged or invented for the presentation.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Pause, Play, Presentation as PresentationIcon, X } from 'lucide-react';
import { api, stepsQuery, useComparisons, useRuns, useSourceIds } from '../api.ts';
import type { v1 } from '@hydrogrid/contracts';
import { mcm, mw, m3, pct } from '../lib/format.ts';
import type { RunListItem, Step } from '../lib/types.ts';
import { emitAudio } from '../lib/audioEvents.ts';
import { useApp, type ScreenId } from '../store.ts';
import { create } from 'zustand';

export const usePresentation = create<{ on: boolean; set: (on: boolean) => void }>(set => ({ on: false, set: on => set({ on }) }));

interface Ctx { steps: Step[]; anomalies: v1.Anomaly[]; ids: Record<string, string> }
interface Chapter {
  id: string; title: string; scenario?: string; screen: ScreenId; modes?: string[];
  /** Hour of interest from the run's own data; undefined when the evidence is absent. */
  hour?: (c: Ctx) => number | undefined;
  /** Caption lines computed from the selected hour. */
  facts: (s: Step, c: Ctx) => string[];
  intro: string;
}

const argmax = (xs: number[]) => xs.reduce((best, v, i) => (v > xs[best] ? i : best), 0);
const served = (s: Step) => { const d = Object.values(s.load_demand_w).reduce((a, b) => a + b, 0); return d > 0 ? Object.values(s.load_served_w).reduce((a, b) => a + b, 0) / d : 1; };

const CHAPTERS: Chapter[] = [
  { id: 'normal', title: '1 · Normal integrated operation', scenario: 'SCN-001', modes: ['hybrid', 'water_priority', 'grid_priority'], screen: 'overview',
    intro: 'Reservoirs, hydro and floating solar, the substation and the water network run as one coupled system, hour by hour.',
    hour: c => argmax(c.steps.map(s => s.solar_ac_w)),
    facts: s => [`Hydro ${mw(s.hydro_power_w)} · solar ${mw(s.solar_ac_w)}`, `Upper ${mcm(s.upper_storage_end_m3)} at ${s.upper_level_end_m.toFixed(2)} m`, `Electricity served ${pct(served(s))}`] },
  { id: 'monsoon', title: '2 · Monsoon rainfall and reservoir response', scenario: 'SCN-002', screen: 'watershed',
    intro: 'Rain on the catchment becomes inflow; the reservoirs rise and the operating rules respond.',
    hour: c => argmax(c.steps.map(s => s.rainfall_mm)),
    facts: s => [`Rainfall ${s.rainfall_mm.toFixed(2)} mm this hour`, `Natural inflow ${m3(s.natural_inflow_m3)}`, `Upper ${mcm(s.upper_storage_end_m3)} · spill ${m3(s.upper_spill_m3)} · lower overflow ${m3(s.lower_spill_m3)}`] },
  { id: 'solar', title: '3 · High solar generation and return pumping', scenario: 'SCN-004', screen: 'generation',
    intro: 'Midday solar surplus drives the return pumps, storing energy as water in the upper reservoir.',
    hour: c => argmax(c.steps.map(s => s.pump_power_w)),
    facts: s => [`Solar ${mw(s.solar_ac_w)} · return pumps ${mw(s.pump_power_w)}`, `Pumping ${s.pump_flow_m3_s.toFixed(2)} m³/s to the upper reservoir`, `Grid export ${mw(s.export_w)} · import ${mw(s.import_w)}`] },
  { id: 'leak', title: '4 · Pipeline leakage detection', scenario: 'SCN-009', screen: 'water',
    intro: 'A leak is injected into the scenario; the detector sees only observable telemetry. This hour is when the detector raised it.',
    hour: c => { const a = c.anomalies.filter(x => x.category === 'leak').sort((x, y) => x.detected_step - y.detected_step)[0]; return a?.detected_step; },
    facts: (s, c) => { const a = c.anomalies.find(x => x.category === 'leak'); return a ? [`Detector alarm on ${c.ids[a.asset_code] ?? a.asset_code} · ${a.severity}`, `Detected at hour ${a.detected_step + 1}`, `Municipal delivered ${m3(s.supply.municipal.delivered_m3)} this hour`] : ['No leak alarm was raised by the detector in this run.']; } },
  { id: 'outage', title: '5 · Grid outage and water–energy dependency', scenario: 'SCN-010', screen: 'electrical',
    intro: 'The grid connection is lost (scenario input). Local generation, pumping and water delivery must adapt.',
    hour: c => { const i = c.steps.findIndex(s => s.active_events.some(e => e.event_type === 'grid_outage')); return i >= 0 ? i : undefined; },
    facts: s => { const pumpUnserved = (s.load_unserved_w.water_distribution_pumping ?? 0) + (s.load_unserved_w.irrigation_pumping ?? 0); const short = Object.values(s.supply).reduce((a, x) => a + x.shortfall_m3, 0);
      return [`Import ${mw(s.import_w)} · export ${mw(s.export_w)}`, `Electricity served ${pct(served(s))} · pumping unserved ${mw(pumpUnserved)}`, `Water shortfall ${m3(short)} this hour`]; } },
  { id: 'ai', title: '6 · Evidence-grounded AI recommendations', scenario: 'SCN-009', screen: 'ai',
    intro: 'Ask Central AI about this run. Every statement is labelled and cites evidence; recommendations require human approval and nothing is actuated.',
    hour: c => c.anomalies.find(x => x.category === 'leak')?.detected_step,
    facts: () => ['Use the suggested questions or ask your own', 'Answers come from the real assistant service (rules or the configured LLM)'] },
  { id: 'compare', title: '7 · Scenario comparison', screen: 'operations',
    intro: 'The same inputs under different dispatch rules: what changes in grid exchange, pumping and storage.',
    facts: () => ['Open the latest saved comparison in the simulation lab', 'KPI differences, heatmaps and balance checks come from persisted runs'] },
];

function pickRun(runs: RunListItem[], ch: Chapter) {
  const of = runs.filter(r => r.scenario_id === ch.scenario && !r.custom_events);
  for (const m of ch.modes ?? []) { const r = of.find(x => x.dispatch_mode === m); if (r) return r; }
  return of[0];
}

export function PresentationMode() {
  const { on, set } = usePresentation();
  const runs = useRuns();
  const comparisons = useComparisons();
  const ids = useSourceIds();
  const client = useQueryClient();
  const { setRun, setStep, setScreen, setComparison, setPlaying, step, runId } = useApp();
  const [idx, setIdx] = useState(0);
  const [auto, setAuto] = useState(false);
  const [ctx, setCtx] = useState<{ chapter: string; run?: RunListItem; steps?: Step[]; anomalies?: v1.Anomaly[]; missing?: string; hour?: number }>();
  const ch = CHAPTERS[idx];
  const token = useRef(0);

  // Enter: fullscreen; leave: restore. Esc exits.
  useEffect(() => {
    if (!on) return;
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') set(false);
      if (e.key === 'PageDown' || (e.key === 'ArrowRight' && e.altKey)) setIdx(i => Math.min(CHAPTERS.length - 1, i + 1));
      if (e.key === 'PageUp' || (e.key === 'ArrowLeft' && e.altKey)) setIdx(i => Math.max(0, i - 1));
    };
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('keydown', key); emitAudio({ type: 'presentation.exit' }); if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined); setAuto(false); };
  }, [on, set]);

  // Load the chapter: real run, its steps and detector anomalies, then the hour from that data.
  useEffect(() => {
    if (!on || !runs.data) return;
    const t = ++token.current;
    // Audio: cancel the previous chapter's narration now; narrate only after this chapter's real data has loaded.
    emitAudio({ type: 'presentation.chapter', chapter: ch.id, title: ch.title });
    setPlaying(false);
    if (ch.id === 'compare') {
      const c = comparisons.data?.[0];
      if (c) setComparison(c.comparison_id);
      setScreen('operations');
      setCtx({ chapter: ch.id, missing: c ? undefined : 'No saved comparison in this project. Prepare the demo set in Operations → Demo, data and admin.' });
      if (c) emitAudio({ type: 'presentation.chapter', chapter: ch.id, title: ch.title, narration: `${ch.title}. ${ch.intro}` });
      return;
    }
    const run = pickRun(runs.data, ch);
    if (!run) { setCtx({ chapter: ch.id, missing: `No ${ch.scenario} run exists for this project. Prepare the demo set in Operations, or run ${ch.scenario} from New run.` }); return; }
    void (async () => {
      const [steps, anomalies] = await Promise.all([
        client.fetchQuery(stepsQuery(run.simulation_run_id) as never) as Promise<Step[]>,
        api<v1.Anomaly[]>(`/api/runs/${run.simulation_run_id}/anomalies`).catch(() => [] as v1.Anomaly[]),
      ]);
      if (t !== token.current) return;
      const hour = ch.hour?.({ steps, anomalies, ids });
      setRun(run.simulation_run_id);
      setScreen(ch.screen);
      // setRun resets the hour; apply the chapter hour afterwards.
      setTimeout(() => { if (t === token.current) setStep(hour ?? 0, 'presentation'); }, 0);
      setCtx({ chapter: ch.id, run, steps, anomalies, hour });
      // Narration from the same computed facts the caption shows (no invented outcome; nothing when evidence is absent).
      const at = steps[Math.min(hour ?? 0, steps.length - 1)];
      if (at) emitAudio({ type: 'presentation.chapter', chapter: ch.id, title: ch.title,
        narration: `${ch.title}. ${ch.intro} Hour ${(hour ?? 0) + 1}. ${ch.facts(at, { steps, anomalies, ids }).join('. ')}.` });
    })();
  }, [on, idx, runs.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Automatic tour: play each chapter's run for 20 s from its hour, then advance.
  useEffect(() => {
    if (!on || !auto) return;
    setPlaying(ch.id !== 'ai' && ch.id !== 'compare');
    const t = setTimeout(() => setIdx(i => (i + 1) % CHAPTERS.length), 20000);
    return () => clearTimeout(t);
  }, [on, auto, idx]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = useMemo(() => (ctx?.chapter === ch.id && ctx.steps && runId === ctx.run?.simulation_run_id ? ctx.steps[Math.min(step, ctx.steps.length - 1)] : undefined), [ctx, ch.id, step, runId]);
  if (!on) return null;
  const facts = current && ctx?.steps ? ch.facts(current, { steps: ctx.steps, anomalies: ctx.anomalies ?? [], ids }) : ctx?.chapter === ch.id && ch.id === 'compare' ? ch.facts({} as Step, { steps: [], anomalies: [], ids }) : [];
  const btn = 'grid h-10 w-10 place-items-center rounded-full border border-white/20 bg-black/40 text-white hover:border-accent disabled:opacity-30';
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex justify-center p-4 md:p-6" role="region" aria-label="Presentation mode">
      <div className="pointer-events-auto w-full max-w-5xl rounded-2xl border border-white/15 bg-[#030b16]/88 p-5 text-white shadow-2xl backdrop-blur-xl">
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.2em] text-accent"><PresentationIcon size={13} />Presentation · chapter {idx + 1} of {CHAPTERS.length}</div>
            <h2 className="mt-1 font-display text-2xl font-semibold md:text-3xl">{ch.title.replace(/^\d+ · /, '')}</h2>
            <p className="mt-1 text-[15px] text-slate-300">{ch.intro}</p>
          </div>
          <button className={btn} onClick={() => set(false)} aria-label="Exit presentation (Esc)"><X size={18} /></button>
        </div>
        {ctx?.chapter === ch.id && ctx.missing ? <p className="mt-3 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-sm text-amber-200">{ctx.missing}</p> : (
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {facts.map(f => <div key={f} className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 font-display text-[17px] font-semibold leading-snug tabular-nums md:text-lg">{f}</div>)}
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-slate-400">
          <button className={btn} onClick={() => setIdx(Math.max(0, idx - 1))} disabled={idx === 0} aria-label="Previous chapter"><ChevronLeft size={18} /></button>
          <button className={btn} onClick={() => setIdx(Math.min(CHAPTERS.length - 1, idx + 1))} disabled={idx === CHAPTERS.length - 1} aria-label="Next chapter"><ChevronRight size={18} /></button>
          <button onClick={() => setAuto(!auto)} className="inline-flex h-10 items-center gap-1.5 rounded-full border border-white/20 bg-black/40 px-4 text-white hover:border-accent" aria-pressed={auto}>
            {auto ? <Pause size={15} /> : <Play size={15} />}{auto ? 'Stop automatic tour' : 'Automatic tour'}</button>
          <div className="flex gap-1" aria-hidden>{CHAPTERS.map((c, i) => <button key={c.id} onClick={() => setIdx(i)} className={`h-1.5 w-6 rounded-full ${i === idx ? 'bg-accent' : 'bg-white/20'}`} tabIndex={-1} />)}</div>
          <span className="ml-auto">{ctx?.run ? `${ctx.run.scenario_id} · ${ctx.run.dispatch_mode.replace('_', ' ')} · run ${ctx.run.simulation_run_id.slice(0, 8)} · hour ${step + 1} · calculated, synthetic` : ''}</span>
        </div>
      </div>
    </div>
  );
}
