import { Suspense, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { Camera, RotateCcw } from 'lucide-react';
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

const CAMERA: Record<TwinKind, { position: [number, number, number]; target: [number, number, number] }> = {
  hydro: { position: [26, 20, 32], target: [0, 3, 4] },
  solar: { position: [0, 22, 30], target: [0, 0, 3] },
  substation: { position: [6, 16, 30], target: [2, 3, 3] },
  pumping: { position: [-4, 14, 26], target: [2, 2, 0] },
};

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
  const ids = useSourceIds();
  const byCode = useMemo(() => new Map((assets.data?.features ?? []).map(f => [f.properties.asset_code, f])), [assets.data]);
  const design = useMemo<Design>(() => Object.fromEntries((assets.data?.features ?? []).map(f => [f.properties.asset_code, f.properties.design_parameters])), [assets.data]);
  const selectedCode = (assets.data?.features ?? []).find(f => f.id === assetId)?.properties.asset_code;
  const codes = TWIN_ASSETS[kind];
  const active = useMemo(() => activeAt(anomalies.data ?? [], hour).filter(a => codes.includes(a.asset_code)), [anomalies.data, hour, codes]);
  const alarms = useMemo(() => new Set(active.map(a => a.asset_code)), [active]);
  const focus = selectedCode && codes.includes(selectedCode) ? selectedCode : codes.find(c => /TRB|FPV001|TRF001|PMP001/.test(c))!;
  const ctx = useMemo(() => ({ selected: selectedCode, alarms, hovered, hover: setHovered, pick: (code: string) => { const id = byCode.get(code)?.id; if (id) setAsset(id); } }),
    [selectedCode, alarms, hovered, byCode, setAsset]);
  const cam = CAMERA[kind];
  // Animate only while visible; reduced motion renders on demand (orbiting and state changes still redraw).
  const frame = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(frame);
  const reducedMotion = useReducedMotion();
  const frameloop = !onScreen ? 'never' : reducedMotion ? 'demand' : 'always';
  const scene = kind === 'hydro' ? <HydroScene s={hydroState(step, design)} /> : kind === 'solar' ? <SolarScene s={solarState(step, design)} />
    : kind === 'substation' ? <SubstationScene s={substationState(step, design)} /> : <PumpingScene s={pumpingState(step, design)} />;
  return (
    <div className={`grid gap-3 ${panel ? 'xl:grid-cols-[1fr_300px]' : ''}`}>
      <div ref={frame} className="relative overflow-hidden rounded-md border border-line bg-[#070b11]" style={{ height }} data-twin={kind} data-frameloop={frameloop}>
        <Canvas frameloop={frameloop} shadows dpr={[1, 1.75]} camera={{ position: cam.position, fov: 38 }} onPointerMissed={() => setHovered(undefined)} aria-label={`${TWIN_TITLE[kind]} 3D view`}>
          <color attach="background" args={['#070b11']} />
          <fog attach="fog" args={['#070b11', 60, 120]} />
          <hemisphereLight args={['#bcd7ff', '#0b1118', 0.55]} />
          <directionalLight position={[15, 25, 12]} intensity={1.1} castShadow shadow-mapSize={[1024, 1024]} />
          <TwinContext.Provider value={ctx}>
            <Suspense fallback={null}>{scene}</Suspense>
          </TwinContext.Provider>
          <OrbitControls ref={controls} target={cam.target} enableDamping maxPolarAngle={Math.PI / 2.1} minDistance={8} maxDistance={80} makeDefault />
        </Canvas>
        <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-1">
          <Badge tone="cyan">{TWIN_TITLE[kind]}</Badge>
          {active.length > 0 && <Badge tone="red">{active.length} active alarm{active.length > 1 ? 's' : ''}</Badge>}
        </div>
        <button onClick={() => { controls.current?.object.position.set(...cam.position); controls.current?.target.set(...cam.target); controls.current?.update(); }}
          className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-md border border-line-strong bg-panel/90 text-ink-2 hover:text-ink" aria-label="Reset 3D view" title="Reset view">
          <RotateCcw size={13} />
        </button>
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
