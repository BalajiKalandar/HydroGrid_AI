import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ContactShadows, Environment, Lightformer, OrbitControls } from '@react-three/drei';
import { Bloom, EffectComposer, Vignette } from '@react-three/postprocessing';
import * as THREE from 'three';
import { Camera, ImageDown, ListTree, Maximize, Minimize, Orbit, RotateCcw, Tags, Volume2, VolumeX, Waves } from 'lucide-react';
import { renderBudget, usePrefs } from '../../lib/preferences.ts';
import { imageUrl, useAnomalies, useAssets, useInspection, useObservations, useSourceIds } from '../../api.ts';
import { useApp } from '../../store.ts';
import { activeAt, CATEGORY_LABEL, healthAt } from '../../lib/health.ts';
import { reasonsForPhase } from '../../lib/reasons.ts';
import { hydroState, pumpingState, solarState, substationState, TWIN_ASSETS, TWIN_PHASE, TWIN_TITLE, type Design, type TwinKind } from '../../lib/twins.ts';
import type { Step } from '../../lib/types.ts';
import { liveValues } from '../AssetPanel.tsx';
import { Badge, Status } from '../ui.tsx';
import { ComponentList } from '../ComponentList.tsx';
import { TwinContext } from './primitives.tsx';
import { useOnScreen, useReducedMotion } from '../../lib/visibility.ts';
import { HydroScene } from './HydroScene.tsx';
import { LIVE_PREVIEW, type TwinPreview } from './waterFx.tsx';
import type { PlannedLoop } from '../../lib/audio/mixPlan.ts';
import { SolarScene } from './SolarScene.tsx';
import { SubstationScene } from './SubstationScene.tsx';
import { PumpingScene } from './PumpingScene.tsx';
import { SpatialAudio } from '../SpatialAudio.tsx';
import { getAudioManager } from '../../lib/audio/manager.ts';
import { useAudioRuntime } from '../../lib/audio/runtime.ts';
import { CameraFly, LoadStrip, PAN_BOUNDS, Snapshot, ToolButton, viewGoal, VIEWS, type FlyGoal, type ViewId } from './TwinTools.tsx';

/** Representative positions of audible equipment in each twin scene (scene units, not metres) for spatial audio. */
const AUDIO_SOURCES: Record<TwinKind, { code: string; position: [number, number, number] }[]> = {
  hydro: [{ code: 'HG001-P2-TRB001', position: [-3.8, 1, 0] }, { code: 'HG001-P2-TRB002', position: [3.8, 1, 0] }, { code: 'HG001-P1-SPW001', position: [0, 8, -3] },
    { code: 'HG001-P1-PST001', position: [-8, 5, 1.6] }, { code: 'HG001-P1-RES001', position: [6, 10, -10] }],
  solar: [{ code: 'HG001-P2-SPP001', position: [3, 0.8, 15.2] }],
  substation: [{ code: 'HG001-P3-TRF001', position: [-1, 2, 8.6] }, { code: 'HG001-P3-TRF002', position: [6, 2, 8.8] }, { code: 'HG001-P3-TRF003', position: [12, 2, 8.8] }],
  pumping: [{ code: 'HG001-P4-PMP001', position: [0, 1, -3] }, { code: 'HG001-P4-PMP002', position: [0, 1, 3] }, { code: 'HG001-P4-RPL001', position: [18, 9.8, -3] }],
};

const CAMERA: Record<TwinKind, { position: [number, number, number]; target: [number, number, number] }> = {
  hydro: { position: [30, 19, 34], target: [0, 3, 4] },
  solar: { position: [16, 20, 32], target: [0, 0, 3] },
  substation: { position: [14, 15, 32], target: [1, 3, 3] },
  pumping: { position: [-14, 13, 26], target: [1, 2, 0] },
};

/** Opening camera move: eases from a wider, higher viewpoint to the preset (skipped under reduced motion). */
function CameraRig({ to, target, reduced, controls }: { to: [number, number, number]; target: [number, number, number]; reduced: boolean; controls: RefObject<ComponentRef<typeof OrbitControls> | null> }) {
  const { camera } = useThree();
  const start = useRef<THREE.Vector3 | null>(null);
  const t = useRef(reduced ? 1 : 0);
  useEffect(() => {
    const end = new THREE.Vector3(...to);
    start.current = reduced ? end : end.clone().multiplyScalar(1.7).add(new THREE.Vector3(0, 10, 0));
    camera.position.copy(start.current);
    t.current = reduced ? 1 : 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useFrame((_, dt) => {
    if (t.current >= 1 || !start.current) return;
    t.current = Math.min(1, t.current + dt / 1.6);
    const e = 1 - Math.pow(1 - t.current, 3);
    camera.position.lerpVectors(start.current, new THREE.Vector3(...to), e);
    controls.current?.target.set(...target);
    controls.current?.update();
  });
  return null;
}

/** Local studio environment for reflections (Lightformers only: nothing is downloaded). */
function Studio() {
  return (
    <Environment resolution={128} frames={1}>
      <Lightformer form="rect" intensity={2.2} color="#dfe6ff" position={[0, 12, -10]} scale={[40, 6, 1]} />
      <Lightformer form="rect" intensity={1.2} color="#ffe2b8" position={[18, 6, 10]} rotation-y={-Math.PI / 2} scale={[20, 4, 1]} />
      <Lightformer form="rect" intensity={0.8} color="#8ea2ff" position={[-18, 4, 6]} rotation-y={Math.PI / 2} scale={[20, 3, 1]} />
      <Lightformer form="circle" intensity={1.5} position={[0, 20, 0]} rotation-x={Math.PI / 2} scale={10} />
    </Environment>
  );
}

/**
 * Engineering digital twin of one equipment group. Representative geometry (not to scale); every state
 * shown comes from the selected engine step, registry ratings, simulated sensor observations or detector
 * alarms. Clicking a component selects that registry asset on every screen; double-clicking flies to it.
 */
export default function EquipmentTwin({ kind, step, height = 420, panel = true, hour: pinned, compact = false }: { kind: TwinKind; step: Step; height?: number; panel?: boolean; hour?: number; compact?: boolean }) {
  const { assetId, setAsset, runId, step: liveHour } = useApp();
  // `hour` pins alarms and the side panel to the same hour as `step` (a frozen view); default follows playback.
  const hour = pinned ?? liveHour;
  const assets = useAssets();
  const anomalies = useAnomalies(runId);
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const [hovered, setHovered] = useState<string>();
  const [orbit, setOrbit] = useState(false);
  const [labels, setLabels] = useState(true);
  const [flow, setFlow] = useState(true);
  const [view, setView] = useState<ViewId | undefined>('iso');
  const [full, setFull] = useState(false);
  const [note, setNote] = useState<string>();
  const [list, setList] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [preview, setPreview] = useState<TwinPreview>(LIVE_PREVIEW);
  useEffect(() => setPreview(LIVE_PREVIEW), [kind]);
  // Illustrative water ambience for the preview (waves on the solar twin, reservoir and spillways on the dam twin).
  // The panel labels these previews visual-only; run state still drives every equipment loop.
  useEffect(() => {
    const m = getAudioManager();
    m.setPreviewLoops(previewAmbience(kind, preview));
    return () => m.setPreviewLoops([]);
  }, [kind, preview]);
  const registry = useRef(new Map<string, THREE.Object3D>());
  const register = useCallback((code: string, obj: THREE.Object3D | null) => { if (obj) registry.current.set(code, obj); else registry.current.delete(code); }, []);
  const fly = useRef<FlyGoal | null>(null);
  const snap = useRef<(() => string) | null>(null);
  const quality = usePrefs(p => p.quality);
  const budget = renderBudget(quality);
  const ids = useSourceIds();
  const audio = useAudioRuntime(s => s.status);
  const byCode = useMemo(() => new Map((assets.data?.features ?? []).map(f => [f.properties.asset_code, f])), [assets.data]);
  const design = useMemo<Design>(() => Object.fromEntries((assets.data?.features ?? []).map(f => [f.properties.asset_code, f.properties.design_parameters])), [assets.data]);
  const selectedCode = (assets.data?.features ?? []).find(f => f.id === assetId)?.properties.asset_code;
  const codes = TWIN_ASSETS[kind];
  const active = useMemo(() => activeAt(anomalies.data ?? [], hour).filter(a => codes.includes(a.asset_code)), [anomalies.data, hour, codes]);
  const alarms = useMemo(() => new Set(active.map(a => a.asset_code)), [active]);
  const focus = selectedCode && codes.includes(selectedCode) ? selectedCode : codes.find(c => /TRB|FPV001|TRF001|PMP001/.test(c))!;

  const cam = CAMERA[kind];
  const wrap = useRef<HTMLDivElement>(null);
  // Animate only while visible; reduced motion renders on demand (orbiting and state changes still redraw).
  const frame = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(frame);
  const reducedMotion = useReducedMotion();
  const frameloop = !onScreen ? 'never' : reducedMotion ? 'demand' : 'always';
  const goTo = useCallback((v: ViewId) => { fly.current = viewGoal(v, cam); setView(v); }, [cam]);
  const focusOn = useCallback((p: THREE.Vector3) => {
    const c = controls.current;
    if (!c) return;
    const dir = c.object.position.clone().sub(c.target).normalize();
    const target = p.clone().clamp(PAN_BOUNDS[kind].min, PAN_BOUNDS[kind].max);
    fly.current = { target, position: target.clone().add(dir.multiplyScalar(14)) };
    setView(undefined);
  }, [kind]);
  const ctx = useMemo(() => ({ selected: selectedCode, alarms, hovered, hover: setHovered, particles: flow ? budget.particles : 0, reduced: reducedMotion, labels, focusOn,
    pick: (code: string) => { const id = byCode.get(code)?.id; if (id) setAsset(id); }, register, showAll: list && showAll }),
  [selectedCode, alarms, hovered, byCode, setAsset, budget.particles, reducedMotion, labels, flow, focusOn, register, list, showAll]);
  /** Component list: select the registry asset and fly to the centre of its 3D group. */
  const goToComponent = (code: string) => {
    ctx.pick(code);
    const obj = registry.current.get(code);
    if (obj) focusOn(new THREE.Box3().setFromObject(obj).getCenter(new THREE.Vector3()));
  };

  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === wrap.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(undefined), 4500); return () => clearTimeout(t); }, [note]);
  // Arrow keys pan the view while the canvas has focus.
  useEffect(() => { const c = controls.current; if (c && frame.current) c.listenToKeyEvents(frame.current); return () => c?.stopListenToKeyEvents(); }, []);

  const toggleFull = () => (document.fullscreenElement === wrap.current ? void document.exitFullscreen() : void wrap.current?.requestFullscreen?.().catch(() => setNote('Fullscreen is not available in this browser.')));
  const reset = () => goTo('iso');
  const listen = async () => {
    const m = getAudioManager();
    if (audio !== 'enabled') {
      await m.enable();
      setNote(useAudioRuntime.getState().status === 'enabled' ? 'Audio on · the mix now follows this twin camera. Press again to hear the selected component.' : 'The browser blocked audio; try again or check site sound settings.');
      return;
    }
    const r = m.audition(focus);
    setNote(r === 'playing' ? `${ids[focus] ?? focus}: 4 s illustrative sample of this hour (not a recording or measurement).` : r === 'idle' ? `${ids[focus] ?? focus} is not operating this hour: silent.`
      : r === 'none' ? 'No operating sound is modelled for this component.' : 'Enable audio first.');
  };
  const save = () => {
    const url = snap.current?.();
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = `hydrogrid-${kind}-twin-hour-${hour + 1}.png`;
    a.click();
    setNote('Image saved (representative geometry, not to scale).');
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.target !== frame.current || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const v = VIEWS.find(x => x.key === k);
    if (v) goTo(v.id);
    else if (k === 'f') toggleFull();
    else if (k === 'r') reset();
    else if (k === 'l') setLabels(x => !x);
    else if (k === 'c') setList(x => !x);
    else if (k === 'o' && !reducedMotion) setOrbit(x => !x);
    else return;
    e.preventDefault();
  };
  const bounds = PAN_BOUNDS[kind];
  /** Water preview: on the dam twin, fly to where the change is visible (reservoir from upstream, or the spillways). */
  const changePreview = (v: TwinPreview) => {
    if (kind === 'hydro' && v.level !== preview.level && v.level !== 'live') { fly.current = { target: new THREE.Vector3(2, 4, -8), position: new THREE.Vector3(14, 28, -33) }; setView(undefined); }
    else if (kind === 'hydro' && v.spill && !preview.spill) { fly.current = { target: new THREE.Vector3(12, 2, 14), position: new THREE.Vector3(44, 20, 36) }; setView(undefined); }
    setPreview(v);
  };

  const scene = kind === 'hydro' ? <HydroScene s={hydroState(step, design)} preview={preview} /> : kind === 'solar' ? <SolarScene s={solarState(step, design)} preview={preview} />
    : kind === 'substation' ? <SubstationScene s={substationState(step, design)} /> : <PumpingScene s={pumpingState(step, design)} />;
  return (
    <div ref={wrap} className={full ? 'flex h-full flex-col gap-3 overflow-hidden bg-canvas p-3' : 'space-y-2'} data-twin-wrap={kind}>
      <div className={`grid min-h-0 gap-3 ${full ? 'flex-1 grid-cols-[1fr_320px]' : panel ? 'xl:grid-cols-[1fr_300px]' : ''}`}>
        <div ref={frame} tabIndex={0} onKeyDown={onKey} aria-label={`${TWIN_TITLE[kind]} 3D view. Drag to orbit, right-drag or arrow keys to pan, scroll to zoom. Keys 1 to 4 views, F fullscreen, C components, L labels, O orbit, R reset.`}
          className="relative overflow-hidden rounded-md border border-line outline-none focus-visible:ring-2 focus-visible:ring-accent"
          style={{ height: full ? '100%' : height, background: 'radial-gradient(120% 100% at 50% 0%, #20242b, #0b0c0f 70%)' }} data-twin={kind} data-frameloop={frameloop}>
          <Canvas frameloop={frameloop} shadows={budget.shadows} dpr={budget.dpr} gl={{ antialias: budget.antialias, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.05 }}
            camera={{ position: cam.position, fov: 38 }} onPointerMissed={() => setHovered(undefined)} aria-label={`${TWIN_TITLE[kind]} 3D view`}>
            <fog attach="fog" args={['#0d0f12', 70, 150]} />
            <hemisphereLight args={['#cfd8ea', '#1a1712', budget.env ? 0.45 : 0.95]} />
            <directionalLight position={[18, 26, 14]} intensity={1.6} color="#fff3e0" castShadow={budget.shadows} shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} shadow-normalBias={0.03}
              shadow-camera-left={-32} shadow-camera-right={32} shadow-camera-top={32} shadow-camera-bottom={-32} />
            <directionalLight position={[-20, 10, -18]} intensity={0.6} color="#8ea2ff" />
            {budget.env && <Studio />}
            <TwinContext.Provider value={ctx}>
              <SpatialAudio owner="twin" sources={AUDIO_SOURCES[kind]} refDistance={12} maxDistance={90}>
                <Suspense fallback={null}>{scene}</Suspense>
              </SpatialAudio>
            </TwinContext.Provider>
            {budget.env && <ContactShadows position={[0, 0.02, 3]} scale={70} opacity={0.45} blur={2.2} far={14} resolution={512} frames={1} color="#000000" />}
            <OrbitControls ref={controls} target={cam.target} makeDefault
              enableDamping dampingFactor={0.075} rotateSpeed={0.55} panSpeed={0.75} zoomSpeed={0.85} keyPanSpeed={14}
              screenSpacePanning zoomToCursor minDistance={6} maxDistance={95} minPolarAngle={0.02} maxPolarAngle={Math.PI / 2.08}
              autoRotate={orbit && !reducedMotion} autoRotateSpeed={0.45}
              onStart={() => { fly.current = null; setView(undefined); }}
              onChange={e => { const t = e?.target.target; if (t && !bounds.containsPoint(t)) t.clamp(bounds.min, bounds.max); }} />
            <CameraRig to={cam.position} target={cam.target} reduced={reducedMotion} controls={controls} />
            <CameraFly goal={fly} controls={controls} reduced={reducedMotion} />
            <Snapshot api={snap} />
            {budget.bloom && !reducedMotion && <EffectComposer multisampling={0}><Bloom intensity={0.55} luminanceThreshold={0.82} luminanceSmoothing={0.2} mipmapBlur /><Vignette offset={0.3} darkness={0.55} /></EffectComposer>}
          </Canvas>
          <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-1">
            <Badge>{TWIN_TITLE[kind]}</Badge>
            {active.length > 0 && <Badge tone="red">{active.length} active alarm{active.length > 1 ? 's' : ''}</Badge>}
            {full && <Badge>hour {hour + 1}</Badge>}
          </div>
          <div className="absolute right-2 top-2 flex flex-col items-end gap-1">
            <div className="flex gap-1" role="toolbar" aria-label="3D twin tools">
              <ToolButton label={audio === 'enabled' ? 'Listen to the selected component' : 'Enable audio for this twin'} pressed={audio === 'enabled'} onClick={() => void listen()}>
                {audio === 'enabled' ? <Volume2 size={13} /> : <VolumeX size={13} />}
              </ToolButton>
              <ToolButton label="Components" title="List and highlight the selectable components (C)" pressed={list} onClick={() => setList(!list)}><ListTree size={13} /></ToolButton>
              <ToolButton label="Labels" title="Show or hide state labels (L)" pressed={labels} onClick={() => setLabels(!labels)}><Tags size={13} /></ToolButton>
              <ToolButton label="Flow animation" title="Show or hide flow particles" pressed={flow} onClick={() => setFlow(!flow)}><Waves size={13} /></ToolButton>
              <ToolButton label="Auto orbit" title="Slow auto orbit (O)" pressed={orbit} disabled={reducedMotion} onClick={() => setOrbit(!orbit)}><Orbit size={13} /></ToolButton>
              <ToolButton label="Save image" title="Save this view as PNG" onClick={save}><ImageDown size={13} /></ToolButton>
              <ToolButton label="Reset 3D view" title="Reset view (R)" onClick={reset}><RotateCcw size={13} /></ToolButton>
              <ToolButton label={full ? 'Exit fullscreen' : 'Fullscreen'} title={full ? 'Exit fullscreen (F or Esc)' : 'Fullscreen (F)'} pressed={full} onClick={toggleFull}>
                {full ? <Minimize size={13} /> : <Maximize size={13} />}
              </ToolButton>
            </div>
            <div className="flex overflow-hidden rounded-md border border-line-strong bg-panel/90 text-[10px] backdrop-blur" role="group" aria-label="Camera views">
              {VIEWS.map(v => (
                <button key={v.id} type="button" onClick={() => goTo(v.id)} aria-pressed={view === v.id} title={`${v.label} view (${v.key})`}
                  className={`px-2 py-1 ${view === v.id ? 'bg-accent/20 text-accent' : 'text-ink-2 hover:text-ink'}`}>{v.label}</button>
              ))}
            </div>
          </div>
          {list && <ComponentList title={TWIN_TITLE[kind]} testId={kind} selected={selectedCode} hovered={hovered} onHover={setHovered} onPick={goToComponent}
            showAll={showAll} onShowAll={setShowAll}
            items={codes.map(code => ({ id: code, name: byCode.get(code)?.properties.name ?? code, tag: ids[code] ?? code.split('-').pop()!, alarm: alarms.has(code) }))} />}
          {(kind === 'hydro' || kind === 'solar') && (!compact || full) && <WaterPreview kind={kind} value={preview} onChange={changePreview} />}
          {note && <div className="pointer-events-none absolute left-1/2 top-12 max-w-[80%] -translate-x-1/2 rounded-md border border-line-strong bg-panel/95 px-3 py-1.5 text-[11px] text-ink-2 shadow-lg" role="status">{note}</div>}
          <div className={`pointer-events-none absolute bottom-2 left-2 right-2 text-[10px] text-ink-3 ${compact && !full ? 'hidden' : ''}`}>
            Representative geometry, not to scale · drag to orbit, right-drag or arrows to pan, scroll to zoom toward the cursor · click selects, double-click flies to a component · speeds follow load / flow fraction of the registry rating (visual cue)
            {hovered && <span className="ml-2 font-mono text-accent">{ids[hovered] ?? hovered}</span>}
          </div>
        </div>
        {(panel || full) && <div className={full ? 'min-h-0 overflow-y-auto' : ''}><TwinPanel kind={kind} step={step} focus={focus} hour={hour} /></div>}
      </div>
      {(!compact || full) && <LoadStrip kind={kind} design={design} />}
    </div>
  );
}

/** Segmented control row for the water preview panel. */
function Seg<T extends string>({ label, options, value, onChange }: { label: string; options: [T, string, string][]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-ink-3">{label}</span>
      <div className="flex overflow-hidden rounded border border-line-strong" role="group" aria-label={label}>
        {options.map(([v, text, title]) => (
          <button key={v} type="button" onClick={() => onChange(v)} aria-pressed={value === v} title={title}
            className={`px-2 py-0.5 ${value === v ? 'bg-accent/20 text-accent' : 'text-ink-2 hover:text-ink'}`}>{text}</button>
        ))}
      </div>
    </div>
  );
}

/**
 * Water preview: shows the scene at high / low upper-reservoir water, with spillways passing water, or in a rougher
 * sea state. Purely visual — it never changes the run, and the panel and labels say so whenever it is active.
 */
function WaterPreview({ kind, value, onChange }: { kind: 'hydro' | 'solar'; value: TwinPreview; onChange: (v: TwinPreview) => void }) {
  const active = value.level !== 'live' || value.spill || (kind === 'solar' && value.waves !== LIVE_PREVIEW.waves);
  return (
    <div className="absolute right-2 top-[4.6rem] space-y-1 rounded-md border border-line-strong bg-panel/90 p-2 text-[10px] backdrop-blur" data-water-preview={kind}>
      <Seg label="Upper level" value={value.level} onChange={level => onChange({ ...value, level })}
        options={[['live', 'Live', 'Level from the selected run hour'], ['high', 'High', 'Preview: full supply level (visual only)'], ['low', 'Low', 'Preview: drawn-down level (visual only)']]} />
      {kind === 'hydro' && <Seg label="Spillways" value={value.spill ? 'spill' : 'live'} onChange={v => onChange({ ...value, spill: v === 'spill' })}
        options={[['live', 'Live', 'Spill from the selected run hour'], ['spill', 'Spill', 'Preview: both spillways passing water (visual only)']]} />}
      {kind === 'solar' && <Seg label="Waves" value={value.waves} onChange={waves => onChange({ ...value, waves })}
        options={[['calm', 'Calm', 'Illustrative sea state'], ['moderate', 'Moderate', 'Illustrative sea state (default)'], ['rough', 'Rough', 'Illustrative sea state']]} />}
      <div className={active ? 'font-semibold text-warn' : 'text-ink-3'}>
        {active ? 'Visual preview only · run values unchanged' : kind === 'solar' ? 'Live level · waves illustrative (no wind series)' : 'Live level and spill from this hour'}
      </div>
    </div>
  );
}

function TwinPanel({ kind, step, focus, hour }: { kind: TwinKind; step: Step; focus: string; hour: number }) {
  const sourceIds = useSourceIds();
  const { runId } = useApp();
  const assets = useAssets();
  const anomalies = useAnomalies(runId);
  const readings = useObservations(runId, { asset_code: focus, step: hour });
  const inspection = useInspection(TWIN_PHASE[kind]);
  const feature = assets.data?.features.find(f => f.properties.asset_code === focus);
  const codes = TWIN_ASSETS[kind];
  const phaseAlarms = (anomalies.data ?? []).filter(a => codes.includes(a.asset_code));
  const active = activeAt(phaseAlarms, hour);
  const health = healthAt(phaseAlarms, hour).find(h => h.asset_code === focus);
  const images = (inspection.data ?? []).filter(i => i.asset_code === focus || (kind === 'solar' && /FPV/.test(i.asset_code) && focus === 'HG001-P2-SPP001'));
  const decisions = reasonsForPhase([...step.reasons, ...step.flags], TWIN_PHASE[kind]);
  const live = liveValues(focus, step);
  const section = 'border-t border-line pt-2.5';
  return (
    <aside className="space-y-2.5 rounded-md border border-line bg-panel-2 p-3 text-xs">
      <div>
        <div className="font-mono text-[11px] text-accent">{sourceIds[focus] ?? focus}{sourceIds[focus] && <span className="ml-2 text-ink-3" title="Engine slot code">{focus}</span>}</div>
        <div className="text-[13px] font-medium text-ink">{feature?.properties.name ?? '…'}</div>
        <div className="mt-1 flex flex-wrap gap-1">
          {feature && <Badge>{feature.properties.asset_type}</Badge>}
          {feature && <Badge>{feature.properties.criticality}</Badge>}
          {health ? <Badge tone={health.band === 'healthy' ? 'green' : health.band === 'attention' ? 'amber' : 'red'}>health {health.score} · {health.band}</Badge> : <Badge tone="green">health 100 · no alarm</Badge>}
        </div>
      </div>
      {live.length > 0 && (
        <div className={section}>
          <div className="mb-1 font-semibold uppercase tracking-wider text-ink-3">Engine state (this hour)</div>
          {live.map(([k, v]) => <div key={k} className="flex justify-between"><span className="text-ink-3">{k}</span><span className="tabular-nums text-ink">{v}</span></div>)}
        </div>
      )}
      <div className={section}>
        <div className="mb-1 font-semibold uppercase tracking-wider text-ink-3">Telemetry (simulated sensors)</div>
        {readings.data?.length ? readings.data.map(o => (
          <div key={o.metric_code} className="flex justify-between gap-2">
            <span className="text-ink-3">{o.metric_code}</span>
            {o.observed_value === null ? <span className="text-ink-3 italic">not simulated</span>
              : <span className="tabular-nums text-ink">{formatObs(o.observed_value, o.unit)}{o.quality_flag !== 'good' && <span className="ml-1 text-amber-300">({o.quality_flag})</span>}</span>}
          </div>
        )) : <div className="text-ink-3">{readings.isLoading ? 'Loading…' : 'No sensor registered on this asset.'}</div>}
      </div>
      <div className={section}>
        <div className="mb-1 font-semibold uppercase tracking-wider text-ink-3">Detector alarms (this group)</div>
        {active.length ? active.map(a => (
          <div key={a.anomaly_id} className="mb-1"><Status kind="alarm" pulse>{a.severity}</Status> <span className="text-ink">{CATEGORY_LABEL[a.category]}</span> <span className="font-mono text-[10px] text-ink-3">{sourceIds[a.asset_code] ?? a.asset_code}</span></div>
        )) : <Status kind="ok">none active this hour</Status>}
      </div>
      <div className={section}>
        <div className="mb-1 flex items-center gap-1 font-semibold uppercase tracking-wider text-ink-3"><Camera size={11} />Inspection</div>
        {images.length ? (
          <div className="grid grid-cols-2 gap-1.5">{images.slice(0, 4).map(img => (
            <figure key={img.image_id} className="overflow-hidden rounded border border-line">
              <img src={imageUrl(img.content_url)} alt={`${img.image_type} image of ${img.asset_code} (twin panel)`} className="aspect-square w-full object-cover" />
              <figcaption className="px-1 py-0.5 text-[10px]"><span className={img.analysis.predicted_class === 'healthy' ? 'text-emerald-300' : 'text-red-300'}>{img.analysis.predicted_class}</span> · {img.image_type}</figcaption>
            </figure>
          ))}</div>
        ) : <div className="text-ink-3">No inspection image for this asset.</div>}
      </div>
      <div className={section}>
        <div className="mb-1 font-semibold uppercase tracking-wider text-ink-3">Engine decisions (this hour)</div>
        {decisions.length ? <ul className="list-disc space-y-0.5 pl-4 text-ink-2">{decisions.map(d => <li key={d.code}>{d.text}</li>)}</ul> : <div className="text-ink-3">No constraint or safety rule active.</div>}
        <div className="mt-1 text-[10px] text-ink-3">Advisory view only; nothing here actuates equipment.</div>
      </div>
    </aside>
  );
}

function formatObs(v: number, unit: string) {
  if (unit === 'W') return Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(2)} MW` : `${(v / 1e3).toFixed(0)} kW`;
  if (unit === 'fraction') return `${(v * 100).toFixed(1)} %`;
  if (unit === 'm3') return `${(v / 1e6).toFixed(2)} MCM`;
  return `${Number(v.toFixed(Math.abs(v) >= 100 ? 1 : 3))} ${unit.replace('m3', 'm³').replace('degC', '°C')}`;
}

const WAVE_LEVEL = { calm: 0.15, moderate: 0.45, rough: 1 } as const;
/** Preview ambience: what the previewed water would sound like (illustrative; not run state). */
function previewAmbience(kind: TwinKind, p: TwinPreview): PlannedLoop[] {
  const out: PlannedLoop[] = [];
  const add = (id: string, loopKind: PlannedLoop['kind'], level: number, phase: PlannedLoop['phase']) => out.push({ id, kind: loopKind, category: 'environment', level, phase });
  if (kind === 'solar') {
    add('waves', 'waves', WAVE_LEVEL[p.waves], 2);
    if (p.level === 'high') add('reservoir', 'reservoir', 0.35, 1);
  }
  if (kind === 'hydro') {
    if (p.level === 'high') { add('reservoir', 'reservoir', 0.6, 1); add('waves', 'waves', 0.3, 1); }
    if (p.level === 'low') add('reservoir', 'reservoir', 0.18, 1);
    if (p.spill) { add('spill', 'spill', 1, 1); add('river', 'river', 0.75, 1); }
  }
  return out;
}
