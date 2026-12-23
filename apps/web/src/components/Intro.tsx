import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Headphones, Pause, Play, SkipForward, Volume2, VolumeX } from 'lucide-react';
import { useActiveProjectName, useAssets, useRuns, useSteps, useTerrain } from '../api.ts';
import { useApp } from '../store.ts';
import { PHASE_COLOR } from '../lib/gisStyle.ts';
import { renderBudget, reducedMotion, usePrefs } from '../lib/preferences.ts';
import { CHAPTERS, chapterAt, STARTS, TOTAL } from '../lib/introStory.ts';
import { emitAudio } from '../lib/audioEvents.ts';
import { getAudioManager } from '../lib/audio/manager.ts';
import { useAudioRuntime } from '../lib/audio/runtime.ts';
import type { IntroScore } from '../lib/audio/introScore.ts';
import { LogoMark } from './Logo.tsx';
import IntroLoop from './IntroLoop.tsx';
import type { IntroCounts } from './intro/IntroWorld.tsx';

// three / R3F load only for the intro (and the twins); the 2D loop is the fallback.
const IntroWorld = lazy(() => import('./intro/IntroWorld.tsx'));

function webglAvailable() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') ?? c.getContext('webgl')); } catch { return false; }
}

class Fallback extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

const SUBTITLE: Record<string, (c: IntroCounts) => string> = {
  clouds: () => 'Synthetic case HG-001 · illustrative sequence, not to scale',
  rain: c => `${c.subcatchments ? `${c.subcatchments} subcatchments` : 'Subcatchments'} drain through tributaries to the main river`,
  runoff: () => 'P1 · inflow is stored in the upper reservoir',
  generate: c => `P2 · ${c.turbines ? `${c.turbines} hydro units` : 'Hydro units'} and ${c.fpv ? `${c.fpv} floating PV blocks` : 'floating PV'} feed the 11 kV bus`,
  transmit: () => 'P3 · pooling substation to the 33 kV grid and local feeders',
  supply: () => 'P4 · treated and raw water for municipal, industrial and agricultural users',
  return: c => `P4 · ${c.pumps ? `${c.pumps} return pumps` : 'Return pumps'} lift water back to the upper reservoir`,
  overview: () => 'Simulation only · the platform never actuates real equipment',
};

/**
 * Opening sequence. 3D story (IntroWorld) when WebGL is available and motion is allowed, otherwise the 2D loop.
 * The overlay shows the chapter, a clickable chapter bar, play/pause, Skip, and real loading progress (registry,
 * terrain, runs, steps). It hands over to the workspace when the story ends and the data is loaded.
 */
export default function Intro({ onDone }: { onDone: () => void }) {
  const threeD = useMemo(() => !reducedMotion() && webglAvailable(), []);
  if (!threeD) return <IntroLoop onDone={onDone} />;
  return <Fallback fallback={<IntroLoop onDone={onDone} />}><Cinematic onDone={onDone} /></Fallback>;
}

function Cinematic({ onDone }: { onDone: () => void }) {
  const quality = usePrefs(p => p.quality);
  const budget = useMemo(() => renderBudget(quality), [quality]);
  const clock = useRef(0);
  const [chapter, setChapter] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [ended, setEnded] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  // Title card until the viewer begins (the click is the gesture browsers require for sound). If audio is already
  // enabled (replay from Settings) the story starts straight away with the score.
  const audioOn = useAudioRuntime(s => s.status) === 'enabled';
  const [started, setStarted] = useState(audioOn);
  const [sound, setSound] = useState<'off' | 'on' | 'blocked'>('off');
  const [countdown, setCountdown] = useState(8);
  const score = useRef<IntroScore | null>(null);
  const run = started && playing;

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
  const counts = useMemo<IntroCounts>(() => {
    const codes = (assets.data?.features ?? []).map(f => f.properties.asset_code);
    const n = (re: RegExp) => codes.filter(c => re.test(c)).length || undefined;
    return { subcatchments: n(/-P1-SCT\d+$/), turbines: n(/-P2-TRB\d+$/), fpv: n(/-P2-FPV\d+$/), pumps: n(/-P4-PMP\d+$/) };
  }, [assets.data]);

  const finish = useRef(() => { getAudioManager().stopIntroScore(1.6); onDone(); });
  finish.current = () => { getAudioManager().stopIntroScore(1.6); onDone(); };

  const startScore = useCallback(async () => {
    const m = getAudioManager();
    if (!m.isEnabled && !(await m.enable())) { setSound('blocked'); return false; }
    score.current = m.startIntroScore();
    setSound(score.current ? 'on' : 'blocked');
    return !!score.current;
  }, []);
  const stopScore = useCallback(() => { getAudioManager().stopIntroScore(0.6); score.current = null; setSound('off'); }, []);
  const begin = useCallback(async (withSound: boolean) => {
    if (withSound) await startScore();
    clock.current = 0; setElapsed(0); setStarted(true); setPlaying(true);
  }, [startScore]);
  // Replay with audio already on: score from the first frame.
  useEffect(() => { if (audioOn && started && !score.current) void startScore(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Title card: begin silently if the viewer does nothing.
  useEffect(() => {
    if (started) return;
    if (countdown <= 0) { void begin(false); return; }
    const t = setTimeout(() => setCountdown(c => c - 1), 1000);
    return () => clearTimeout(t);
  }, [started, countdown, begin]);
  // Drive the score from the story clock every animation frame.
  useEffect(() => {
    let raf = 0;
    const tick = () => { score.current?.update(clock.current, run); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [run]);
  useEffect(() => () => getAudioManager().stopIntroScore(1.2), []);
  // Chapter bar progress (4 Hz is enough for the bar; the scene reads the clock every frame).
  useEffect(() => { const i = setInterval(() => setElapsed(clock.current), 250); return () => clearInterval(i); }, []);
  // Short stage cues only when the full score is not playing.
  useEffect(() => { const cue = CHAPTERS[chapter].cue; if (cue && started && !score.current) emitAudio({ type: 'intro.stage', stage: cue }); }, [chapter, started]);
  // Hand over when the story has ended and the data is loaded.
  useEffect(() => { if (!ended || !ready) return; const t = setTimeout(() => finish.current(), 1400); return () => clearTimeout(t); }, [ended, ready]);

  const startedRef = useRef(started);
  startedRef.current = started;
  const jump = useCallback((i: number) => { clock.current = STARTS[i] + 0.001; setElapsed(clock.current); setEnded(false); setPlaying(true); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !startedRef.current) { void begin(true); return; }
      if (e.key === 'Escape' || e.key === 'Enter') finish.current();
      else if (e.key === ' ') { e.preventDefault(); setPlaying(p => !p); }
      else if (e.key === 'ArrowRight') jump(Math.min(CHAPTERS.length - 1, chapterAt(clock.current) + 1));
      else if (e.key === 'ArrowLeft') jump(Math.max(0, chapterAt(clock.current) - 1));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [jump, begin]);

  const c = CHAPTERS[chapter];
  const colour = c.phase ? PHASE_COLOR[c.phase] : '#e5e7eb';
  return (
    <div className="fixed inset-0 z-[90] overflow-hidden bg-[#05080d] text-white" role="dialog" aria-label="HydroGrid AI introduction" data-intro="3d" data-intro-chapter={c.id}>
      <Suspense fallback={<div className="absolute inset-0 grid place-items-center"><LogoMark size={64} spin /></div>}>
        <div className="absolute inset-0">
          <IntroWorld clock={clock} playing={run} total={TOTAL} chapter={chapter} counts={counts} budget={budget}
            onChapter={setChapter} onEnd={() => setEnded(true)} />
        </div>
      </Suspense>
      {/* Legibility gradients */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/60 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-72 bg-gradient-to-t from-black/85 via-black/40 to-transparent" />

      {/* Brand */}
      <div className="absolute left-6 top-5 flex items-center gap-3">
        <LogoMark size={38} spin={run} />
        <div>
          <div className="font-display text-lg font-semibold leading-tight tracking-tight">HydroGrid <span className="text-accent">AI</span></div>
          <div className="text-[11px] text-white/55">{project ?? 'Active project'} · water–energy digital twin</div>
        </div>
      </div>
      {started && (
        <button onClick={() => (sound === 'on' ? stopScore() : void startScore())} aria-pressed={sound === 'on'}
          aria-label={sound === 'on' ? 'Mute intro soundtrack' : 'Play intro soundtrack'} title={sound === 'blocked' ? 'The browser blocked audio; click again' : undefined}
          className="absolute right-[11.25rem] top-5 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3.5 py-2 text-sm text-white/90 backdrop-blur hover:border-accent">
          {sound === 'on' ? <Volume2 size={15} /> : <VolumeX size={15} />}{sound === 'on' ? 'Sound on' : sound === 'blocked' ? 'Sound blocked' : 'Sound off'}
        </button>
      )}
      <button onClick={() => finish.current()} autoFocus={started}
        className="absolute right-5 top-5 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-sm text-white/90 backdrop-blur hover:border-accent">
        Skip intro <SkipForward size={15} /> <kbd className="ml-1 rounded border border-white/15 px-1 font-mono text-[10px] text-white/50">Esc</kbd>
      </button>

      {!started && (
        <div className="absolute inset-0 grid place-items-center bg-black/35 backdrop-blur-[2px]" data-intro-card>
          <div className="hg-rise flex flex-col items-center text-center">
            <LogoMark size={72} spin />
            <h1 className="mt-5 font-display text-4xl font-semibold tracking-tight md:text-5xl">HydroGrid <span className="text-accent">AI</span></h1>
            <p className="mt-2 text-base text-white/75">From a raindrop on the hills to power in the grid — and back again.</p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <button autoFocus onClick={() => void begin(true)} className="inline-flex items-center gap-2 rounded-full bg-accent px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-accent/30 hover:brightness-110">
                <Headphones size={16} /> Begin with sound
              </button>
              <button onClick={() => void begin(false)} className="rounded-full border border-white/20 bg-white/5 px-5 py-2.5 text-sm text-white/85 hover:border-white/40">Begin silently</button>
            </div>
            <p className="mt-4 font-mono text-[11px] text-white/45">Best with headphones · original generated soundtrack · starts silently in {countdown}s</p>
          </div>
        </div>
      )}

      {/* Chapter caption */}
      <div className={`absolute bottom-[8.5rem] ${started ? '' : 'hidden'} left-1/2 w-[min(760px,92vw)] -translate-x-1/2 text-center`}>
        <div key={c.id} className="hg-rise">
          <div className="font-mono text-[11px] uppercase tracking-[0.22em]" style={{ color: colour }}>
            {String(chapter + 1).padStart(2, '0')} / {String(CHAPTERS.length).padStart(2, '0')}{c.phase ? ` · Phase ${c.phase}` : ''}
          </div>
          <h1 className="mt-1.5 font-display text-3xl font-semibold tracking-tight md:text-4xl">{c.title}</h1>
          <p className="mt-1.5 text-sm text-white/70">{SUBTITLE[c.id](counts)}</p>
        </div>
      </div>

      {/* Chapter bar, play/pause, loading */}
      <div className={`absolute bottom-8 left-1/2 w-[min(860px,92vw)] -translate-x-1/2 ${started ? '' : 'hidden'}`}>
        <div className="flex items-center gap-3">
          <button onClick={() => { if (ended) jump(0); else setPlaying(p => !p); }} aria-label={playing && !ended ? 'Pause intro' : 'Play intro'}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/15 bg-white/5 hover:border-accent">
            {playing && !ended ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <div className="flex flex-1 gap-1.5" role="tablist" aria-label="Intro chapters">
            {CHAPTERS.map((ch, i) => {
              const fill = Math.max(0, Math.min(1, (elapsed - STARTS[i]) / ch.duration));
              const col = ch.phase ? PHASE_COLOR[ch.phase] : '#e5e7eb';
              return (
                <button key={ch.id} role="tab" aria-selected={i === chapter} onClick={() => jump(i)} title={ch.title} className="group flex-1 py-2">
                  <div className="h-1 overflow-hidden rounded-full bg-white/12 transition-all group-hover:h-1.5">
                    <div className="h-full rounded-full" style={{ width: `${fill * 100}%`, background: col, transition: 'width 0.25s linear' }} />
                  </div>
                </button>
              );
            })}
          </div>
          {ended && (
            <button onClick={() => finish.current()} className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-white shadow-lg hover:brightness-110">
              Enter workspace <ArrowRight size={14} />
            </button>
          )}
        </div>
        <div className="mt-1.5 flex justify-between pl-11 font-mono text-[10.5px] text-white/45">
          <span role="status">{ready ? 'Twin data loaded' : `Loading ${tasks.find(t => !t.done)?.label.toLowerCase()}… ${doneCount}/${tasks.length}`}</span>
          <span>Illustrative · not to scale · Space pause · ← → chapters</span>
        </div>
      </div>
    </div>
  );
}

