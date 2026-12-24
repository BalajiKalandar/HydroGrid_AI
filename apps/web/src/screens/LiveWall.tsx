import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Box, Maximize, Minimize, Monitor, Pause, Play, Repeat, RotateCcw, Snowflake, Sun, Waves, Zap, type LucideIcon } from 'lucide-react';
import { useAssets, useRegistryGraph, useSourceIds } from '../api.ts';
import { GLBoundary } from '../components/GLBoundary.tsx';
import { Twin } from '../components/twins/Twin.tsx';
import { Badge, Button, Empty, Skeleton } from '../components/ui.tsx';
import type { Neighbour } from '../components/AssetViewer.tsx';
import type { TwinKind } from '../lib/twins.ts';
import { useApp } from '../store.ts';
import { useRunData } from './common.tsx';

const AssetViewer = lazy(() => import('../components/AssetViewer.tsx'));

/**
 * Live wall (Presentation Files): the four flagship views side by side, all driven by the selected run.
 * Global controls play, pause, loop and pace the shared timeline; each quarter can be frozen on its current hour
 * (its twin, alarms and side panel then stay on that hour) or opened in its own fullscreen view.
 */
type Quad = 'hydro' | 'solar' | 'substation' | 'explorer';
const QUADS: { id: Quad; title: string; caption: string; icon: LucideIcon; twin?: TwinKind }[] = [
  { id: 'hydro', title: 'Dam and hydropower station', caption: 'Reservoir level, spillways, penstock and turbines', icon: Waves, twin: 'hydro' },
  { id: 'solar', title: 'Floating solar plant', caption: 'Pontoons on the upper reservoir, inverters, plant transformer', icon: Sun, twin: 'solar' },
  { id: 'substation', title: 'Pooling substation and grid connection', caption: '11/33 kV transformers, busbars and feeders', icon: Zap, twin: 'substation' },
  { id: 'explorer', title: 'Asset Explorer', caption: 'One asset and everything connected to it, across all four phases', icon: Box },
];
const SPEEDS = [1, 2, 4];

/** Panel height so the 2 × 2 grid fills the screen: above the timeline, or the whole screen in wall fullscreen. */
function usePanelHeight(ref: React.RefObject<HTMLDivElement | null>, full: boolean) {
  const [h, setH] = useState(300);
  useLayoutEffect(() => {
    const fit = () => {
      const top = ref.current?.getBoundingClientRect().top ?? 200;
      const bottom = full ? 10 : 104 + 16;          // the shared timeline sits under the page
      setH(Math.max(240, Math.floor((window.innerHeight - top - bottom - 8) / 2) - 66));   // 66 = quadrant header, padding and borders
    };
    fit(); const t = setTimeout(fit, 150);
    window.addEventListener('resize', fit);
    return () => { clearTimeout(t); window.removeEventListener('resize', fit); };
  }, [ref, full]);
  return h;
}

function Quadrant({ q, hour, frozen, onFreeze, children }: { q: typeof QUADS[number]; hour: number; frozen: boolean; onFreeze: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  // Each view keeps its own fullscreen (with its side panel); this button presses it.
  const full = () => (box.current?.querySelector<HTMLButtonElement>('button[title="Fullscreen (F)"], button[aria-label="Fullscreen"]'))?.click();
  const tool = 'grid h-7 w-7 place-items-center rounded-md border border-line text-ink-2 hover:border-accent hover:text-ink';
  return (
    <section ref={box} className="glass flex min-w-0 flex-col overflow-hidden rounded-xl border border-line" data-live-quad={q.id}>
      <header className="flex items-center gap-2 border-b border-line/80 px-3 py-1.5">
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-accent/10 ring-1 ring-accent/25"><q.icon size={13} className="text-accent" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[13px] font-semibold text-ink">{q.title}</h3>
          <p className="truncate text-[11px] text-ink-3">{q.caption}</p>
        </div>
        {frozen ? <Badge tone="amber">Frozen · hour {hour + 1}</Badge> : <Badge tone="green">Live · hour {hour + 1}</Badge>}
        <button className={tool} onClick={onFreeze} aria-pressed={frozen} aria-label={frozen ? `Resume ${q.title}` : `Freeze ${q.title}`} title={frozen ? 'Resume: follow the shared timeline again' : 'Freeze this view on its current hour'}>
          {frozen ? <Play size={13} /> : <Snowflake size={13} />}
        </button>
        <button className={tool} onClick={full} aria-label={`Fullscreen ${q.title}`} title="Fullscreen (Esc to return)"><Maximize size={13} /></button>
      </header>
      <div className="min-h-0 flex-1 p-1.5">{children}</div>
    </section>
  );
}

function ExplorerQuad({ step, height }: { step: Parameters<typeof Twin>[0]['step'] | undefined; height: number }) {
  const assets = useAssets();
  const graph = useRegistryGraph();
  const ids = useSourceIds();
  const features = useMemo(() => assets.data?.features ?? [], [assets.data]);
  const [picked, setPicked] = useState<string>();
  // Opens on the lower reservoir (links into all four phases), else on the most connected asset.
  const start = useMemo(() => {
    if (!graph.data) return undefined;
    const lower = features.find(f => f.properties.asset_type === 'reservoir' && /lower/i.test(f.properties.name));
    if (lower) return lower;
    const deg = new Map<string, number>();
    for (const c of graph.data.connections) for (const id of [c.source_asset_id, c.target_asset_id]) deg.set(id, (deg.get(id) ?? 0) + 1);
    const code = new Map(graph.data.assets.map(a => [a.asset_id, a.asset_code]));
    const best = [...deg.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    return features.find(f => f.properties.asset_code === code.get(best ?? ''));
  }, [graph.data, features]);
  const asset = features.find(f => f.id === picked) ?? start ?? features[0];
  const neighbours = useMemo<Neighbour[]>(() => {
    if (!asset || !graph.data) return [];
    const byCode = new Map(features.map(f => [f.properties.asset_code, f]));
    const code = new Map(graph.data.assets.map(a => [a.asset_id, a.asset_code]));
    const me = asset.properties.asset_code, out: Neighbour[] = [], seen = new Set<string>();
    for (const c of graph.data.connections) {
      const s = code.get(c.source_asset_id), t = code.get(c.target_asset_id);
      const other = s === me ? t : t === me ? s : undefined;
      const f = other ? byCode.get(other) : undefined;
      if (!f || seen.has(f.id)) continue;
      seen.add(f.id); out.push({ f, relation: c.connection_type, direction: s === me ? 'out' : 'in' });
    }
    return out.slice(0, 14);
  }, [asset, graph.data, features]);
  if (!asset) return <Skeleton className="h-full" />;
  return (
    <GLBoundary height={height} what="Asset viewer">
      <Suspense fallback={<Skeleton className="h-full" />}>
        <AssetViewer asset={asset} neighbours={neighbours} step={step} sourceIds={ids} onSelect={setPicked} height={height} />
      </Suspense>
    </GLBoundary>
  );
}

export function LiveWall() {
  const { run, steps, step } = useRunData();
  const { playing, setPlaying, speed, setSpeed, setStep } = useApp();
  const [loop, setLoop] = useState(true);
  const [frozen, setFrozen] = useState<Partial<Record<Quad, number>>>({});
  const grid = useRef<HTMLDivElement>(null);
  const wall = useRef<HTMLDivElement>(null);
  const [wallFull, setWallFull] = useState(false);
  useEffect(() => {
    const on = () => setWallFull(!!wall.current && !!document.fullscreenElement && (document.fullscreenElement === wall.current || wall.current.contains(document.fullscreenElement)));
    document.addEventListener('fullscreenchange', on); return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const toggleWall = () => (document.fullscreenElement ? void document.exitFullscreen() : void wall.current?.requestFullscreen?.());
  const height = usePanelHeight(grid, wallFull);
  const count = steps?.length ?? 0;
  // Continuous demo: when playback reaches the last hour, start again from hour 1.
  const was = useRef(playing);
  useEffect(() => {
    if (loop && was.current && !playing && count && step >= count - 1) { setStep(0, 'replay'); setPlaying(true); }
    was.current = playing;
  }, [playing, loop, count, step, setStep, setPlaying]);
  if (!run || !steps) return <Empty>No simulation run selected. Choose a run in the header (or use New run) to start the live wall.</Empty>;
  const hourOf = (id: Quad) => Math.min(frozen[id] ?? step, count - 1);
  const toggle = (id: Quad) => setFrozen(f => ({ ...f, [id]: f[id] === undefined ? step : undefined }));
  const allFrozen = QUADS.every(q => frozen[q.id] !== undefined);
  return (
    <div ref={wall} className={wallFull ? 'space-y-2 overflow-hidden bg-canvas p-2' : 'space-y-2'} data-live-wall>
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel-2/60 px-3 py-2" role="toolbar" aria-label="Live wall controls">
        <Button onClick={() => { if (step >= count - 1) setStep(0, 'replay'); setPlaying(!playing); }} aria-label={playing ? 'Pause all' : 'Play all'}>
          {playing ? <Pause size={14} /> : <Play size={14} />}{playing ? 'Pause all' : 'Play all'}
        </Button>
        <Button variant="outline" onClick={() => { setStep(0, 'replay'); }} title="Back to hour 1"><RotateCcw size={14} />Restart</Button>
        <div className="flex items-center gap-1 rounded-lg border border-line bg-panel p-0.5" role="radiogroup" aria-label="Playback speed">
          {SPEEDS.map(s => <button key={s} role="radio" aria-checked={speed === s} onClick={() => setSpeed(s)}
            className={`rounded-md px-2 py-1 text-xs font-medium ${speed === s ? 'bg-accent-strong text-white' : 'text-ink-2 hover:text-ink'}`}>{s}×</button>)}
        </div>
        <Button variant={loop ? 'primary' : 'outline'} onClick={() => setLoop(v => !v)} aria-pressed={loop} title="Start again from hour 1 at the end of the run"><Repeat size={14} />Loop</Button>
        <Button variant="outline" onClick={() => setFrozen(allFrozen ? {} : Object.fromEntries(QUADS.map(q => [q.id, step])))}>
          {allFrozen ? <Play size={14} /> : <Snowflake size={14} />}{allFrozen ? 'Resume all views' : 'Freeze all views'}
        </Button>
        <Button variant={wallFull ? 'primary' : 'outline'} onClick={toggleWall} title="All four views on the whole screen (Esc to return)">
          {wallFull ? <Minimize size={14} /> : <Monitor size={14} />}{wallFull ? 'Exit fullscreen wall' : 'Fullscreen wall'}
        </Button>
        <span className="ml-auto text-xs text-ink-3">Hour <b className="text-ink">{step + 1}</b>/{count} · {run.scenario_id} {run.scenario_name} · synthetic run</span>
      </div>
      <div ref={grid} className="grid grid-cols-1 gap-2 lg:grid-cols-2">
        {QUADS.map(q => {
          const h = hourOf(q.id);
          return (
            <Quadrant key={q.id} q={q} hour={h} frozen={frozen[q.id] !== undefined} onFreeze={() => toggle(q.id)}>
              {/* Compact twins: 3D view only on the wall; their own fullscreen adds the side panel, previews and load strip. */}
              {q.twin ? <Twin kind={q.twin} step={steps[h]} height={height} panel={false} hour={h} compact /> : <ExplorerQuad step={steps[h]} height={height} />}
            </Quadrant>
          );
        })}
      </div>
    </div>
  );
}
