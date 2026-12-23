/**
 * U8 asset viewer: the selected registry asset with its directly connected infrastructure, drawn with the same
 * illustrative glyphs as the site block. Shapes and distances are model-space (not engineering dimensions); states
 * (running, flows) follow the selected engine step.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { Grid, Line, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { Label3D, LabelLayerProvider, LabelOverlay, LabelProjector } from './Labels3D.tsx';
import { Camera, Eye, Grid3x3, Layers3, Lightbulb, ListTree, Maximize, Ruler, ScanLine, Square } from 'lucide-react';
import { ComponentList } from './ComponentList.tsx';
import type { AssetFeature, Step } from '../lib/types.ts';
import { PHASE_COLOR } from '../lib/palette.ts';
import { renderBudget, usePrefs } from '../lib/preferences.ts';
import { AssetGlyph } from './SiteBlock.tsx';

type Preset = 'iso' | 'top' | 'front' | 'side';
type Light = 'studio' | 'day' | 'night';
export interface Neighbour { f: AssetFeature; relation: string; direction: 'in' | 'out' }

export interface AssetViewerProps {
  asset: AssetFeature; neighbours: Neighbour[]; step?: Step; sourceIds: Record<string, string>;
  onSelect: (id: string) => void; height?: number;
}

export default function AssetViewer({ asset, neighbours, step, sourceIds, onSelect, height = 520 }: AssetViewerProps) {
  const quality = usePrefs(p => p.quality);
  const budget = renderBudget(quality);
  const [preset, setPreset] = useState<Preset>('iso');
  const [wire, setWire] = useState(false);
  const [ghost, setGhost] = useState(false);
  const [light, setLight] = useState<Light>('studio');
  const [section, setSection] = useState(1);
  const [exploded, setExploded] = useState(false);
  const [isolate, setIsolate] = useState(false);
  const [measure, setMeasure] = useState(false);
  const [points, setPoints] = useState<THREE.Vector3[]>([]);
  const [list, setList] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [hoverId, setHover] = useState<string>();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => { setPoints([]); }, [asset.id, measure]);
  const tool = (on: boolean) => `grid h-8 w-8 place-items-center rounded-lg border bg-panel/85 backdrop-blur transition-colors ${on ? 'border-accent text-accent' : 'border-line-strong text-ink-2 hover:border-accent hover:text-ink'}`;
  const snapshot = () => {
    const url = canvas.current?.toDataURL('image/png');
    if (url) Object.assign(document.createElement('a'), { href: url, download: `${sourceIds[asset.properties.asset_code] ?? asset.properties.asset_code}-model.png` }).click();
  };
  const dist = points.length === 2 ? points[0].distanceTo(points[1]) : undefined;
  return (
    <div ref={wrap} className="relative overflow-hidden rounded-xl border border-line" style={{ height, background: light === 'night' ? 'radial-gradient(120% 90% at 50% 0%, #141821, #050608 72%)' : 'radial-gradient(120% 90% at 50% 0%, #262b33, #0b0c0f 75%)' }}>
      <LabelLayerProvider>
      <Canvas ref={canvas} dpr={budget.dpr} gl={{ antialias: budget.antialias, preserveDrawingBuffer: true, localClippingEnabled: true }} camera={{ fov: 38, position: [12, 9, 13] }}
        aria-label={`3D view of ${asset.properties.name} and connected assets`}>
        <Scene {...{ asset, neighbours, step, sourceIds, onSelect, preset, wire, ghost, light, section, exploded, isolate, measure, hoverId, setHover }} showAll={list && showAll} onMeasure={p => setPoints(ps => (ps.length >= 2 ? [p] : [...ps, p]))} points={points} />
        <LabelProjector />
      </Canvas>
      <LabelOverlay />
      </LabelLayerProvider>

      <div className="absolute right-3 top-3 flex flex-col items-end gap-1.5">
        <div className="flex gap-1.5">
          {(['iso', 'top', 'front', 'side'] as Preset[]).map(p => <button key={p} className={`${tool(preset === p)} w-auto px-2 text-[11px] font-medium capitalize`} onClick={() => setPreset(p)} aria-pressed={preset === p}>{p}</button>)}
        </div>
        <div className="flex gap-1.5">
          <button className={tool(list)} onClick={() => setList(!list)} aria-pressed={list} aria-label="Components" title="List and highlight the asset and its connected components"><ListTree size={14} /></button>
          <button className={tool(wire)} onClick={() => setWire(!wire)} aria-pressed={wire} aria-label="Wireframe" title="Solid / wireframe"><Grid3x3 size={14} /></button>
          <button className={tool(ghost)} onClick={() => setGhost(!ghost)} aria-pressed={ghost} aria-label="Transparent materials" title="Transparent materials"><Eye size={14} /></button>
          <button className={tool(exploded)} onClick={() => setExploded(!exploded)} aria-pressed={exploded} aria-label="Exploded view" title="Exploded: spread connected assets"><Layers3 size={14} /></button>
          <button className={tool(isolate)} onClick={() => setIsolate(!isolate)} aria-pressed={isolate} aria-label="Isolate asset" title="Isolate the selected asset"><Square size={14} /></button>
          <button className={tool(light !== 'studio')} onClick={() => setLight(light === 'studio' ? 'day' : light === 'day' ? 'night' : 'studio')} aria-label={`Lighting: ${light}`} title={`Lighting preset: ${light}`}><Lightbulb size={14} /></button>
          <button className={tool(measure)} onClick={() => setMeasure(!measure)} aria-pressed={measure} aria-label="Measure distance" title="Measure: click two points on the ground"><Ruler size={14} /></button>
          <button className={tool(false)} onClick={snapshot} aria-label="Screenshot" title="Save a PNG of this view"><Camera size={14} /></button>
          <button className={tool(false)} onClick={() => (document.fullscreenElement ? void document.exitFullscreen() : void wrap.current?.requestFullscreen())} aria-label="Fullscreen" title="Fullscreen"><Maximize size={14} /></button>
        </div>
      </div>
      {list && <ComponentList title="Asset viewer" testId="asset" className="left-3 top-3" selected={asset.id} hovered={hoverId} onHover={setHover}
        onPick={id => { setHover(undefined); if (id !== asset.id) onSelect(id); }} showAll={showAll} onShowAll={setShowAll}
        items={[{ f: asset, group: 'Selected asset', rel: '' }, ...neighbours.map(n => ({ f: n.f, group: 'Connected (registry graph)', rel: `${n.direction === 'out' ? '→' : '←'} ` }))]
          .map(({ f, group, rel }) => ({ id: f.id, name: f.properties.name, tag: `${rel}${sourceIds[f.properties.asset_code] ?? f.properties.asset_code.split('-').pop()}`, group }))} />}
      <div className="absolute bottom-3 right-3 w-52 rounded-lg border border-line-strong bg-panel/85 p-2.5 text-[11px] text-ink-2 backdrop-blur">
        <label className="flex items-center justify-between"><span className="inline-flex items-center gap-1"><ScanLine size={12} />Section plane</span><span className="tabular-nums text-ink-3">{section >= 1 ? 'off' : `${Math.round(section * 100)} %`}</span></label>
        <input type="range" min={0.05} max={1} step={0.01} value={section} onChange={e => setSection(Number(e.target.value))} className="w-full" aria-label="Section plane position" />
      </div>
      <div className="absolute bottom-3 left-3 max-w-[420px] rounded-lg border border-line-strong bg-panel/85 px-3 py-2 text-[10.5px] leading-snug text-ink-3 backdrop-blur">
        {measure && <div className="mb-1 font-semibold text-accent">{dist != null ? `Distance ${dist.toFixed(2)} model units` : `Click ${2 - points.length} point${points.length === 1 ? '' : 's'} on the ground`}</div>}
        Shapes are <b className="text-ink-2">illustrative</b> and laid out schematically around the selected asset; measurements are model-space, not verified engineering dimensions.
        Unit running state follows the selected hour. {neighbours.length} connected asset{neighbours.length === 1 ? '' : 's'} from the registry graph.
      </div>
    </div>
  );
}

interface SceneProps extends Omit<AssetViewerProps, 'height'> {
  preset: Preset; wire: boolean; ghost: boolean; light: Light; section: number; exploded: boolean; isolate: boolean; measure: boolean;
  onMeasure: (p: THREE.Vector3) => void; points: THREE.Vector3[];
  hoverId?: string; setHover: (id?: string) => void; showAll: boolean;
}

/** Ground ring that outlines a component when hovered in the list or 3D, or when "highlight all" is on. */
function HighlightRing({ r, on, strong }: { r: number; on: boolean; strong: boolean }) {
  if (!on) return null;
  return <mesh position={[0, 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]} userData={{ keepMaterial: true }}><ringGeometry args={[r, r + 0.18, 48]} /><meshBasicMaterial color={strong ? '#e2e8f0' : '#8ea2ff'} transparent opacity={strong ? 1 : 0.7} /></mesh>;
}

function Scene(p: SceneProps) {
  const { camera, gl, scene, invalidate } = useThree();
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const plane = useMemo(() => new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), []);
  const R = p.exploded ? 10 : 7;
  useLayoutEffect(() => {
    const d = p.exploded ? 27 : 22;
    const pos: Record<Preset, [number, number, number]> = { iso: [d * 0.7, d * 0.55, d * 0.75], top: [0, d * 1.3, 0.001], front: [0, d * 0.3, d], side: [d, d * 0.3, 0] };
    camera.position.set(...pos[p.preset]); camera.lookAt(0, 0, 0); controls.current?.target.set(0, 0.8, 0); controls.current?.update(); invalidate();
  }, [p.preset, p.exploded, camera, invalidate]);
  useEffect(() => { plane.constant = -12 + 24 * p.section; gl.clippingPlanes = p.section >= 1 ? [] : [plane]; invalidate(); }, [p.section, gl, plane, invalidate]);
  // Solid / wireframe / transparent: applied to every mesh material after each render of the tree.
  useEffect(() => {
    scene.traverse(o => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (!m || (o as THREE.Mesh).userData.keepMaterial) return;
      for (const mat of Array.isArray(m) ? m : [m]) {
        if ('wireframe' in mat) (mat as THREE.MeshStandardMaterial).wireframe = p.wire;
        if (mat.userData.baseOpacity == null) mat.userData.baseOpacity = mat.opacity;
        mat.transparent = p.ghost || mat.userData.baseOpacity < 1;
        mat.opacity = p.ghost ? Math.min(0.35, mat.userData.baseOpacity) : mat.userData.baseOpacity;
        mat.needsUpdate = true;
      }
    });
    invalidate();
  });
  const isDay = p.light !== 'night';
  const placed = p.neighbours.map((n, i) => {
    const a = (i / Math.max(1, p.neighbours.length)) * Math.PI * 2 + Math.PI / 4;
    return { ...n, pos: [Math.cos(a) * R, 0, Math.sin(a) * R] as [number, number, number] };
  });
  const pr = p.asset.properties;
  const ground = (e: ThreeEvent<MouseEvent>) => { if (!p.measure) return; e.stopPropagation(); p.onMeasure(e.point.clone().setY(0.02)); };
  return (
    <>
      <OrbitControls ref={controls} makeDefault enableDamping maxPolarAngle={Math.PI * 0.495} minDistance={4} maxDistance={60} />
      <ambientLight intensity={p.light === 'night' ? 0.15 : p.light === 'studio' ? 0.7 : 0.5} />
      <hemisphereLight args={[isDay ? '#cfe8ff' : '#1b2a4a', '#2a2118', p.light === 'night' ? 0.2 : 0.6]} />
      <directionalLight position={p.light === 'studio' ? [8, 14, 6] : p.light === 'day' ? [14, 18, -6] : [-6, 10, 4]} intensity={p.light === 'night' ? 0.35 : 1.6} color={p.light === 'day' ? '#fff4dd' : p.light === 'night' ? '#8aa4ff' : '#ffffff'} />
      {p.light === 'studio' && <directionalLight position={[-10, 6, -8]} intensity={0.5} color="#9cc9ff" />}
      <Grid args={[40, 40]} cellSize={1} sectionSize={5} cellColor="#1e3a5f" sectionColor="#2b5b8a" fadeDistance={45} infiniteGrid position={[0, 0, 0]} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.001, 0]} onClick={ground} userData={{ keepMaterial: true }}>
        <planeGeometry args={[60, 60]} /><meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
      {/* selected asset on a pedestal */}
      <group>
        <mesh position={[0, -0.05, 0]} receiveShadow userData={{ keepMaterial: true }}><cylinderGeometry args={[2.6, 2.8, 0.1, 48]} /><meshStandardMaterial color="#0f2236" metalness={0.3} roughness={0.6} /></mesh>
        <mesh position={[0, 0.01, 0]} rotation={[-Math.PI / 2, 0, 0]} userData={{ keepMaterial: true }}><ringGeometry args={[2.55, 2.7, 64]} /><meshBasicMaterial color="#22d3ee" /></mesh>
        <HighlightRing r={2.9} on={p.hoverId === p.asset.id || p.showAll} strong={p.hoverId === p.asset.id} />
        <group scale={2.2}><AssetGlyph type={pr.asset_type} code={pr.asset_code} color={PHASE_COLOR[pr.phase_id]} step={p.step} isDay={isDay} /></group>
        <Label3D position={[0, 4.6, 0]}>
          <div className="pointer-events-none whitespace-nowrap rounded border border-accent/60 bg-[#0e1014]/90 px-2 py-0.5 text-[11px] font-semibold text-indigo-100">{p.sourceIds[pr.asset_code] ?? pr.asset_code} · {pr.asset_type}</div>
        </Label3D>
      </group>
      {!p.isolate && placed.map(n => (
        <group key={n.f.id}>
          <Line points={[[0, 0.3, 0], [n.pos[0], 0.3, n.pos[2]]]} color={n.direction === 'out' ? '#22d3ee' : '#a78bfa'} lineWidth={1.5} dashed dashSize={0.4} gapSize={0.25} />
          <group position={n.pos} onClick={e => { e.stopPropagation(); if (!p.measure) p.onSelect(n.f.id); }} onPointerOver={e => { e.stopPropagation(); p.setHover(n.f.id); document.body.style.cursor = 'pointer'; }} onPointerOut={() => { p.setHover(undefined); document.body.style.cursor = 'default'; }}>
            <HighlightRing r={1.7} on={p.hoverId === n.f.id || p.showAll} strong={p.hoverId === n.f.id} />
            <group scale={1.3}><AssetGlyph type={n.f.properties.asset_type} code={n.f.properties.asset_code} color={PHASE_COLOR[n.f.properties.phase_id]} step={p.step} isDay={isDay} /></group>
            <Label3D position={[0, 3, 0]}>
              <div className="pointer-events-none whitespace-nowrap rounded border border-white/15 bg-[#0e1014]/80 px-1.5 py-0.5 text-[10px] text-slate-100">
                {p.sourceIds[n.f.properties.asset_code] ?? n.f.properties.asset_code} <span className="text-slate-400">{n.direction === 'out' ? '→' : '←'} {n.relation.replace(/_/g, ' ')}</span></div>
            </Label3D>
          </group>
        </group>
      ))}
      {p.points.map((pt, i) => <mesh key={i} position={pt} userData={{ keepMaterial: true }}><sphereGeometry args={[0.15, 16, 16]} /><meshBasicMaterial color="#fbbf24" /></mesh>)}
      {p.points.length === 2 && <Line points={[p.points[0], p.points[1]]} color="#fbbf24" lineWidth={2} />}
    </>
  );
}
