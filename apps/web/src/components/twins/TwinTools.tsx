/**
 * Viewing and analysis tools shared by every engineering twin: smooth camera flights (view presets,
 * double-click focus), PNG snapshot, and a run-long loading strip for the twin's equipment group.
 * Everything shown is derived from engine steps and registry ratings; nothing here actuates equipment.
 */
import { useEffect, useMemo, useRef, type ComponentRef, type MutableRefObject, type ReactNode, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { useApp } from '../../store.ts';
import { useAnomalies, useSteps } from '../../api.ts';
import { hydroState, loadingBand, pumpingState, solarState, substationState, TWIN_ASSETS, type Design, type TwinKind } from '../../lib/twins.ts';
import type { Step } from '../../lib/types.ts';

type Controls = ComponentRef<typeof OrbitControls>;
export type Vec3 = [number, number, number];
export interface FlyGoal { position: THREE.Vector3; target: THREE.Vector3 }

export type ViewId = 'iso' | 'front' | 'side' | 'top';
export const VIEWS: { id: ViewId; label: string; key: string }[] = [
  { id: 'iso', label: 'Iso', key: '1' }, { id: 'front', label: 'Front', key: '2' }, { id: 'side', label: 'Side', key: '3' }, { id: 'top', label: 'Top', key: '4' },
];

/** Camera position for a named view, keeping the preset's distance to its target. */
export function viewGoal(view: ViewId, preset: { position: Vec3; target: Vec3 }): FlyGoal {
  const target = new THREE.Vector3(...preset.target);
  const d = new THREE.Vector3(...preset.position).distanceTo(target);
  const offset = view === 'iso' ? new THREE.Vector3(...preset.position).sub(target)
    : view === 'front' ? new THREE.Vector3(0, d * 0.32, d * 0.95)
      : view === 'side' ? new THREE.Vector3(d * 0.95, d * 0.32, 0)
        : new THREE.Vector3(0, d * 1.05, 0.01);
  return { position: target.clone().add(offset), target };
}

/** Pan limits per twin (scene units) so the plant cannot be dragged out of view. */
export const PAN_BOUNDS: Record<TwinKind, THREE.Box3> = {
  hydro: new THREE.Box3(new THREE.Vector3(-26, -1, -22), new THREE.Vector3(26, 14, 24)),
  solar: new THREE.Box3(new THREE.Vector3(-26, -1, -20), new THREE.Vector3(26, 10, 24)),
  substation: new THREE.Box3(new THREE.Vector3(-22, -1, -16), new THREE.Vector3(26, 12, 20)),
  pumping: new THREE.Box3(new THREE.Vector3(-22, -1, -18), new THREE.Vector3(26, 14, 18)),
};

/** Eases the camera and orbit target toward `goal` (about 0.8 s), then hands control back to the user. */
export function CameraFly({ goal, controls, reduced }: { goal: MutableRefObject<FlyGoal | null>; controls: RefObject<Controls | null>; reduced: boolean }) {
  const { camera, invalidate } = useThree();
  const from = useRef<{ position: THREE.Vector3; target: THREE.Vector3; t: number; goal: FlyGoal } | null>(null);
  useFrame((_, dt) => {
    const c = controls.current;
    if (!c) return;
    if (goal.current && from.current?.goal !== goal.current) {
      from.current = { position: camera.position.clone(), target: c.target.clone(), t: reduced ? 1 : 0, goal: goal.current };
    }
    const f = from.current;
    if (!f) return;
    f.t = Math.min(1, f.t + dt / 0.8);
    const e = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2;
    camera.position.lerpVectors(f.position, f.goal.position, e);
    c.target.lerpVectors(f.target, f.goal.target, e);
    c.update();
    invalidate();
    if (f.t >= 1) { from.current = null; if (goal.current === f.goal) goal.current = null; }
  });
  return null;
}

/** Registers a function that renders the current frame and returns it as a PNG data URL. */
export function Snapshot({ api }: { api: MutableRefObject<(() => string) | null> }) {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    api.current = () => { gl.render(scene, camera); return gl.domElement.toDataURL('image/png'); };
    return () => { api.current = null; };
  }, [api, gl, scene, camera]);
  return null;
}

/** Loading fraction (0–1.2) of the twin's main equipment group at one step, plus its label. */
const METRIC: Record<TwinKind, { label: string; value: (s: Step, d: Design) => number }> = {
  hydro: { label: 'Hydro units · output / rated', value: (s, d) => { const u = hydroState(s, d).units; const r = u.reduce((a, x) => a + x.rated_w, 0); return r > 0 ? u.reduce((a, x) => a + x.power_w, 0) / r : 0; } },
  solar: { label: 'Floating solar · AC output / AC capacity', value: (s, d) => { const b = solarState(s, d).blocks; const c = b.reduce((a, x) => a + x.capacity_w, 0); return c > 0 ? b.reduce((a, x) => a + x.ac_w, 0) / c : 0; } },
  substation: { label: 'Main transformer · loading', value: (s, d) => substationState(s, d).main.loading },
  pumping: { label: 'Return pumps · input / rated', value: (s, d) => { const p = pumpingState(s, d).pumps; const r = p.reduce((a, x) => a + x.rated_w, 0); return r > 0 ? p.reduce((a, x) => a + x.power_w, 0) / r : 0; } },
};
const BAND_BG: Record<string, string> = { idle: 'bg-ink-3/25', normal: 'bg-emerald-400/80', warning: 'bg-amber-400/90', limit: 'bg-red-500' };

/**
 * Run-long loading strip for the twin's equipment group: one bar per engine hour, coloured by the loading band,
 * detector-alarm hours marked in red. Clicking a bar seeks the timeline to that hour.
 */
export function LoadStrip({ kind, design }: { kind: TwinKind; design: Design }) {
  const { runId, step: hour, setStep } = useApp();
  const steps = useSteps(runId);
  const anomalies = useAnomalies(runId);
  const metric = METRIC[kind];
  const values = useMemo(() => (steps.data ?? []).map(s => Math.max(0, metric.value(s, design))), [steps.data, metric, design]);
  const alarmHours = useMemo(() => {
    const codes = TWIN_ASSETS[kind];
    const set = new Set<number>();
    for (const a of anomalies.data ?? []) {
      if (!codes.includes(a.asset_code)) continue;
      const end = a.end_step ?? a.detected_step;
      for (let h = a.detected_step; h <= end; h++) set.add(h);
    }
    return set;
  }, [anomalies.data, kind]);
  if (!values.length) return null;
  const peak = Math.max(...values);
  const peakHour = values.indexOf(peak);
  const mean = values.reduce((a, v) => a + v, 0) / values.length;
  const now = values[hour] ?? 0;
  // Scale to the run's peak (at least 20 %) so low-loading runs stay readable; the scale is printed below.
  const top = Math.max(0.2, peak);
  return (
    <div className="rounded-md border border-line bg-panel-2 px-3 py-2" data-twin-strip={kind}>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px]">
        <span className="font-semibold uppercase tracking-wider text-ink-3">{metric.label} · whole run</span>
        <span className="flex flex-wrap gap-x-3 tabular-nums text-ink-2">
          <Stat label="this hour" value={pct(now)} />
          <Stat label="mean" value={pct(mean)} />
          <Stat label={`peak (hour ${peakHour + 1})`} value={pct(peak)} />
          {alarmHours.size > 0 && <span className="text-red-300">{alarmHours.size} alarm hour{alarmHours.size > 1 ? 's' : ''}</span>}
          <span className="text-ink-3">calculated · synthetic</span>
        </span>
      </div>
      <div className="flex h-10 items-end gap-px" role="group" aria-label={`${metric.label} by hour; select an hour to move the timeline`}>
        {values.map((v, i) => (
          <button key={i} type="button" onClick={() => setStep(i, 'seek')} title={`Hour ${i + 1}: ${pct(v)}${alarmHours.has(i) ? ' · detector alarm' : ''}`}
            aria-label={`Hour ${i + 1}, ${pct(v)}`} aria-current={i === hour ? 'true' : undefined}
            className={`relative flex h-full min-w-0 flex-1 items-end rounded-[1px] ${i === hour ? 'bg-accent/20 outline outline-1 outline-accent' : 'hover:bg-ink-3/10'}`}>
            <span className={`block w-full rounded-[1px] ${BAND_BG[loadingBand(v)]}`} style={{ height: `${Math.max(4, Math.min(100, (v / top) * 100))}%` }} />
            {alarmHours.has(i) && <span className="absolute inset-x-0 top-0 h-[3px] bg-red-500" />}
          </button>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-ink-3"><span>hour 1</span><span>bar height 0–{pct(top)} · green normal · amber ≥ 80 % · red at limit · red top mark = alarm</span><span>hour {values.length}</span></div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <span><span className="text-ink-3">{label} </span><span className="text-ink">{value}</span></span>;
}
const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)} %`;

/** Small square toolbar button used on the twin canvas. */
export function ToolButton({ label, title, pressed, disabled, onClick, children }: { label: string; title?: string; pressed?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={title ?? label} disabled={disabled} aria-pressed={pressed}
      className={`grid h-7 w-7 place-items-center rounded-md border bg-panel/90 backdrop-blur hover:text-ink disabled:opacity-40 ${pressed ? 'border-accent text-accent' : 'border-line-strong text-ink-2'}`}>
      {children}
    </button>
  );
}
