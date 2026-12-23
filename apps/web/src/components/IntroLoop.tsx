import { useEffect, useMemo, useRef, useState } from 'react';
import { SkipForward } from 'lucide-react';
import { useActiveProjectName, useAssets, useRuns, useSteps, useTerrain } from '../api.ts';
import { useApp } from '../store.ts';
import { PHASE_COLOR } from '../lib/gisStyle.ts';
import { ENTITY } from '../lib/palette.ts';
import { reducedMotion } from '../lib/preferences.ts';
import { LogoMark } from './Logo.tsx';
import { emitAudio } from '../lib/audioEvents.ts';

/**
 * 2D opening sequence (fallback for reduced motion or no WebGL): the HydroGrid closed loop is drawn link by link — water stored (P1) falls through the turbines (P2),
 * the energy reaches the grid (P3), the grid powers supply and return pumping (P4), and pumped water returns to storage.
 * Each node shows the active project's registry count for that phase; the progress bar counts real requests (registry,
 * terrain, runs, steps). No map, no imagery, no network beyond the app's own API. Skip is always available; reduced
 * motion shows the finished diagram and continues as soon as the data is loaded.
 */
const NODES = [
  { phase: 1, x: 190, y: 120, title: 'Store', name: 'Watershed and reservoir' },
  { phase: 2, x: 710, y: 120, title: 'Generate', name: 'Hydro and floating solar' },
  { phase: 3, x: 710, y: 400, title: 'Transmit', name: 'Substation and grid' },
  { phase: 4, x: 190, y: 400, title: 'Supply and return', name: 'Distribution and pumping' },
] as const;
const LINKS = [
  { from: 0, to: 1, kind: 'water', label: 'release through turbines' },
  { from: 1, to: 2, kind: 'energy', label: 'generation to 33 kV' },
  { from: 2, to: 3, kind: 'energy', label: 'power for plants and pumps' },
  { from: 3, to: 0, kind: 'water', label: 'pumped return to storage' },
] as const;
const R = 46;

export default function IntroLoop({ onDone }: { onDone: () => void }) {
  const reduced = reducedMotion();
  const [stage, setStage] = useState(reduced ? 5 : 0);
  // Audio cue per loop stage (silent unless the user has enabled audio; reduced motion shows the static diagram silently).
  useEffect(() => { if (!reduced && stage > 0) emitAudio({ type: 'intro.stage', stage: ['store', 'generate', 'transmit', 'supply', 'ready'][stage - 1] }); }, [stage, reduced]);
  const assets = useAssets();
  const terrain = useTerrain();
  const runs = useRuns();
  const runId = useApp(s => s.runId) ?? runs.data?.[0]?.simulation_run_id;
  const steps = useSteps(runId);
  const project = useActiveProjectName();
  const tasks = [
    { label: 'Asset registry', done: assets.isSuccess || assets.isError },
    { label: 'Engineering terrain', done: terrain.isSuccess || terrain.isError || terrain.fetchStatus === 'idle' },
    { label: 'Simulation runs', done: runs.isSuccess || runs.isError },
    { label: 'Hourly engine steps', done: !runId ? runs.isSuccess : steps.isSuccess || steps.isError },
  ];
  const doneCount = tasks.filter(t => t.done).length;
  const ready = doneCount === tasks.length;
  const counts = useMemo(() => {
    const c: Record<number, number> = {};
    for (const f of assets.data?.features ?? []) c[f.properties.phase_id] = (c[f.properties.phase_id] ?? 0) + 1;
    return c;
  }, [assets.data]);
  const finish = useRef(onDone);
  finish.current = onDone;
  const readyRef = useRef(ready);
  readyRef.current = ready;

  // Choreography: mark, then one link every 0.9 s, then wait for real data and hand over.
  useEffect(() => {
    let cancelled = false;
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
    (async () => {
      if (!reduced) {
        await wait(700);
        for (let k = 1; k <= 5 && !cancelled; k++) { setStage(k); await wait(k === 5 ? 700 : 900); }
      }
      while (!cancelled && !readyRef.current) await wait(150);
      await wait(reduced ? 300 : 500);
      if (!cancelled) finish.current();
    })();
    return () => { cancelled = true; };
  }, [reduced]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.key === 'Enter') finish.current(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const caption = stage === 0 ? 'Water–energy digital twin'
    : stage <= 4 ? `0${stage} · ${NODES[stage - 1].title} — P${stage} ${NODES[stage - 1].name}`
    : 'Loop closed · entering the workspace';

  return (
    <div className="hg-dots fixed inset-0 z-[90] overflow-hidden bg-[#0a0b0d] text-white" role="dialog" aria-label="HydroGrid AI introduction">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(55%_50%_at_50%_48%,transparent,rgba(10,11,13,0.92))]" />
      <svg viewBox="0 0 900 520" className="absolute left-1/2 top-[46%] w-[min(1000px,94vw)] -translate-x-1/2 -translate-y-1/2" aria-hidden>
        <defs>
          <marker id="hgi-arrow-water" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 Z" fill={ENTITY.upper} /></marker>
          <marker id="hgi-arrow-energy" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 Z" fill="#fbbf24" /></marker>
        </defs>
        {LINKS.map((l, i) => {
          const a = NODES[l.from], b = NODES[l.to];
          const len = Math.hypot(b.x - a.x, b.y - a.y);
          const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
          const x1 = a.x + ux * (R + 8), y1 = a.y + uy * (R + 8), x2 = b.x - ux * (R + 10), y2 = b.y - uy * (R + 10);
          const d = `M${x1},${y1} L${x2},${y2}`;
          const segLen = Math.hypot(x2 - x1, y2 - y1);
          const on = stage >= i + 1;
          const colour = l.kind === 'water' ? ENTITY.upper : '#fbbf24';
          const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
          const vertical = Math.abs(uy) > 0.5;
          return (
            <g key={i}>
              <path d={d} stroke="#2a2f37" strokeWidth={2} fill="none" strokeDasharray="4 6" />
              <path d={d} className="hg-draw" stroke={colour} strokeWidth={3} fill="none" strokeDasharray={segLen} strokeDashoffset={on ? 0 : segLen}
                markerEnd={on ? `url(#hgi-arrow-${l.kind})` : undefined} />
              {on && !reduced && [0, 0.33, 0.66].map(o => (
                <circle key={o} r={3.2} fill={colour}>
                  <animateMotion dur="2.4s" begin={`${o * 2.4}s`} repeatCount="indefinite" path={d} />
                </circle>
              ))}
              <text x={vertical ? mx + (l.from === 1 ? 16 : -16) : mx} y={vertical ? my : my + (l.from === 0 ? -14 : 24)} textAnchor={vertical ? (l.from === 1 ? 'start' : 'end') : 'middle'}
                fontSize={12} fill={on ? '#c7ccd6' : '#4a505a'} className="font-mono" style={{ transition: 'fill 0.6s' }}>{l.label}</text>
            </g>
          );
        })}
        {NODES.map((n, i) => {
          const on = stage >= i + 1;
          const c = PHASE_COLOR[n.phase];
          return (
            <g key={n.phase} style={{ opacity: on ? 1 : 0.25, transition: 'opacity 0.6s' }}>
              <circle cx={n.x} cy={n.y} r={R} fill="#121418" stroke={c} strokeWidth={on ? 2.5 : 1.5} />
              <circle cx={n.x} cy={n.y} r={R - 9} fill="none" stroke={c} strokeOpacity={0.25} strokeDasharray="2 5" />
              <text x={n.x} y={n.y - 4} textAnchor="middle" fontSize={20} fontWeight={700} fill={c} className="font-display">P{n.phase}</text>
              <text x={n.x} y={n.y + 16} textAnchor="middle" fontSize={11} fill="#9aa1ad" className="font-mono">{counts[n.phase] != null ? `${counts[n.phase]} assets` : '…'}</text>
              <text x={n.x} y={n.y + (n.y < 260 ? -R - 14 : R + 24)} textAnchor="middle" fontSize={13} fontWeight={600} fill="#e5e7eb" letterSpacing="0.12em">{n.title.toUpperCase()}</text>
            </g>
          );
        })}
      </svg>

      {/* Centre: mark, name, project */}
      <div className="absolute left-1/2 top-[46%] flex -translate-x-1/2 -translate-y-1/2 flex-col items-center text-center">
        <LogoMark size={76} spin={!reduced} />
        <h1 className="mt-4 font-display text-3xl font-semibold tracking-tight">HydroGrid <span className="text-accent">AI</span></h1>
        <p className="mt-1 max-w-[260px] text-xs text-slate-400">{project ?? 'Active project'} · simulated, never actuating</p>
      </div>

      {/* Step caption */}
      <div key={caption} className="hg-rise absolute bottom-[17vh] left-1/2 -translate-x-1/2 whitespace-nowrap font-mono text-[13px] uppercase tracking-[0.18em] text-slate-300">{caption}</div>

      {/* Real loading progress: one segment per request */}
      <div className="absolute bottom-10 left-1/2 w-[min(520px,86vw)] -translate-x-1/2">
        <div className="mb-1.5 flex justify-between font-mono text-[11px] text-slate-500">
          <span>{ready ? 'Twin data loaded' : `Loading ${tasks.find(t => !t.done)?.label.toLowerCase()}…`}</span>
          <span className="tabular-nums">{doneCount}/{tasks.length}</span>
        </div>
        <div className="flex gap-1" role="progressbar" aria-valuemin={0} aria-valuemax={tasks.length} aria-valuenow={doneCount}>
          {tasks.map(t => <div key={t.label} className={`h-1 flex-1 rounded-full transition-colors duration-500 ${t.done ? 'bg-accent' : 'bg-white/10'}`} />)}
        </div>
      </div>
      <button onClick={() => finish.current()} className="absolute right-5 top-5 inline-flex items-center gap-2 rounded-md border border-white/15 bg-white/5 px-4 py-2 text-sm text-white/90 hover:border-accent" autoFocus>
        Skip intro <SkipForward size={15} />
      </button>
    </div>
  );
}
