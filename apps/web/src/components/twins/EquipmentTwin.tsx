import { Suspense, useEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ContactShadows, Environment, Lightformer, OrbitControls } from '@react-three/drei';
import { Bloom, EffectComposer, Vignette } from '@react-three/postprocessing';
import * as THREE from 'three';
import { Camera, Orbit, RotateCcw } from 'lucide-react';
import { renderBudget, usePrefs } from '../../lib/preferences.ts';
import { imageUrl, useAnomalies, useAssets, useInspection, useObservations, useSourceIds } from '../../api.ts';
import { useApp } from '../../store.ts';
import { activeAt, CATEGORY_LABEL, healthAt } from '../../lib/health.ts';
import { reasonsForPhase } from '../../lib/reasons.ts';
import { hydroState, pumpingState, solarState, substationState, TWIN_ASSETS, TWIN_PHASE, TWIN_TITLE, type Design, type TwinKind } from '../../lib/twins.ts';
import type { Step } from '../../lib/types.ts';
import { liveValues } from '../AssetPanel.tsx';
import { Badge, Status } from '../ui.tsx';
import { TwinContext } from './primitives.tsx';
import { useOnScreen, useReducedMotion } from '../../lib/visibility.ts';
import { HydroScene } from './HydroScene.tsx';
import { SolarScene } from './SolarScene.tsx';
import { SubstationScene } from './SubstationScene.tsx';
import { PumpingScene } from './PumpingScene.tsx';
import { SpatialAudio } from '../SpatialAudio.tsx';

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
 * alarms. Clicking a component selects that registry asset on every screen.
 */
export default function EquipmentTwin({ kind, step, height = 420, panel = true }: { kind: TwinKind; step: Step; height?: number; panel?: boolean }) {
  const { assetId, setAsset, runId, step: hour } = useApp();
  const assets = useAssets();
  const anomalies = useAnomalies(runId);
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const [hovered, setHovered] = useState<string>();
  const [orbit, setOrbit] = useState(false);
  const quality = usePrefs(p => p.quality);
  const budget = renderBudget(quality);
  const ids = useSourceIds();
  const byCode = useMemo(() => new Map((assets.data?.features ?? []).map(f => [f.properties.asset_code, f])), [assets.data]);
  const design = useMemo<Design>(() => Object.fromEntries((assets.data?.features ?? []).map(f => [f.properties.asset_code, f.properties.design_parameters])), [assets.data]);
  const selectedCode = (assets.data?.features ?? []).find(f => f.id === assetId)?.properties.asset_code;
  const codes = TWIN_ASSETS[kind];
  const active = useMemo(() => activeAt(anomalies.data ?? [], hour).filter(a => codes.includes(a.asset_code)), [anomalies.data, hour, codes]);
  const alarms = useMemo(() => new Set(active.map(a => a.asset_code)), [active]);
  const focus = selectedCode && codes.includes(selectedCode) ? selectedCode : codes.find(c => /TRB|FPV001|TRF001|PMP001/.test(c))!;

  const cam = CAMERA[kind];
  // Animate only while visible; reduced motion renders on demand (orbiting and state changes still redraw).
  const frame = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(frame);
  const reducedMotion = useReducedMotion();
  const frameloop = !onScreen ? 'never' : reducedMotion ? 'demand' : 'always';
  const ctx = useMemo(() => ({ selected: selectedCode, alarms, hovered, hover: setHovered, particles: budget.particles, reduced: reducedMotion,
    pick: (code: string) => { const id = byCode.get(code)?.id; if (id) setAsset(id); } }),
  [selectedCode, alarms, hovered, byCode, setAsset, budget.particles, reducedMotion]);
  const scene = kind === 'hydro' ? <HydroScene s={hydroState(step, design)} /> : kind === 'solar' ? <SolarScene s={solarState(step, design)} />
    : kind === 'substation' ? <SubstationScene s={substationState(step, design)} /> : <PumpingScene s={pumpingState(step, design)} />;
  return (
    <div className={`grid gap-3 ${panel ? 'xl:grid-cols-[1fr_300px]' : ''}`}>
      <div ref={frame} className="relative overflow-hidden rounded-md border border-line" style={{ height, background: 'radial-gradient(120% 100% at 50% 0%, #20242b, #0b0c0f 70%)' }} data-twin={kind} data-frameloop={frameloop}>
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
          <OrbitControls ref={controls} target={cam.target} enableDamping maxPolarAngle={Math.PI / 2.1} minDistance={8} maxDistance={90} makeDefault autoRotate={orbit && !reducedMotion} autoRotateSpeed={0.45} />
          <CameraRig to={cam.position} target={cam.target} reduced={reducedMotion} controls={controls} />
          {budget.bloom && !reducedMotion && <EffectComposer multisampling={0}><Bloom intensity={0.55} luminanceThreshold={0.82} luminanceSmoothing={0.2} mipmapBlur /><Vignette offset={0.3} darkness={0.55} /></EffectComposer>}
        </Canvas>
        <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-1">
          <Badge>{TWIN_TITLE[kind]}</Badge>
          {active.length > 0 && <Badge tone="red">{active.length} active alarm{active.length > 1 ? 's' : ''}</Badge>}
        </div>
        <div className="absolute right-2 top-2 flex gap-1">
          <button onClick={() => setOrbit(!orbit)} aria-pressed={orbit} disabled={reducedMotion}
            className={`grid h-7 w-7 place-items-center rounded-md border bg-panel/90 hover:text-ink disabled:opacity-40 ${orbit ? 'border-accent text-accent' : 'border-line-strong text-ink-2'}`} aria-label="Auto orbit" title="Slow auto orbit">
            <Orbit size={13} />
          </button>
          <button onClick={() => { controls.current?.object.position.set(...cam.position); controls.current?.target.set(...cam.target); controls.current?.update(); }}
            className="grid h-7 w-7 place-items-center rounded-md border border-line-strong bg-panel/90 text-ink-2 hover:text-ink" aria-label="Reset 3D view" title="Reset view">
            <RotateCcw size={13} />
          </button>
        </div>
        <div className="pointer-events-none absolute bottom-2 left-2 right-2 text-[10px] text-ink-3">
          Representative geometry, not to scale · drag to orbit, scroll to zoom, click a component to select it · rotation and particle speed follow load / flow fraction of the registry rating (visual cue, not shaft speed)
          {hovered && <span className="ml-2 font-mono text-accent">{ids[hovered] ?? hovered}</span>}
        </div>
      </div>
      {panel && <TwinPanel kind={kind} step={step} focus={focus} />}
    </div>
  );
}

function TwinPanel({ kind, step, focus }: { kind: TwinKind; step: Step; focus: string }) {
  const sourceIds = useSourceIds();
  const { runId, step: hour } = useApp();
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
