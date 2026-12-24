import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Line, OrbitControls, OrthographicCamera, PerspectiveCamera } from '@react-three/drei';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { Label3D, LabelLayerProvider, LabelOverlay, LabelProjector } from './Labels3D.tsx';
import { Boxes, Eye, Layers3, ListTree, LocateFixed, Moon, Rotate3d, ScanLine, Square, Sun, Tag, TreePine } from 'lucide-react';
import { SiteFlora } from './SiteFlora.tsx';
import { ComponentList } from './ComponentList.tsx';
import type { AssetFeature, Step } from '../lib/types.ts';
import type { VersionTerrain } from '../lib/terrain.ts';
import { frameFor, pointInRing, rng, sampleTerrain, scatter, SEGMENTS, sunAt, surfaceAt, toXZ, toY, waterLevels, type Ring, type SiteFrame, type TerrainSample } from '../lib/siteModel.ts';
import { PHASE_COLOR } from '../lib/palette.ts';
import { linkFlow, activity } from '../lib/networkFlows.ts';
import { renderBudget, usePrefs } from '../lib/preferences.ts';
import { useOnScreen, useReducedMotion } from '../lib/visibility.ts';
import { liveValues } from './AssetPanel.tsx';
import { AudioAnchor, SpatialAudio } from './SpatialAudio.tsx';

/**
 * U3 signature site block: a miniature of the active version's engineering area. Terrain is the version DEM (or an explicit
 * flat slab), assets sit at their registry geometry, water levels, flows, unit states, sun and rain follow the selected
 * engine step. Building, tower, plant and panel shapes are illustrative (not engineering dimensions) and labelled as such.
 */
export interface SiteBlockProps {
  features: AssetFeature[]; step?: Step; terrain?: VersionTerrain; selectedId?: string; onSelect: (id?: string) => void;
  sourceIds: Record<string, string>; alarms: Set<string>; connections: { source: string; target: string; type: string }[]; height?: number;
  /** U5: draw only this phase's infrastructure (terrain and reservoirs always stay). */
  focusPhase?: number;
}

type CamPreset = 'iso' | 'top' | 'front' | 'side';
/** Natural landscape look (illustrative, not land-cover data): green valley floor → grassland → dry upland → rock,
 *  rock on steep slopes, soil strata on the cut faces. */
const RELIEF = ['#4c8a32', '#57963a', '#62a040', '#6fa545', '#80a84c', '#91a956'];
const STRATA = ['#5a8a34', '#6e4f33', '#8a6440', '#9a7a55', '#7a6650', '#55473a'].map(c => new THREE.Color(c));
const CUT_LINE = '#d6e4c3';

export default function SiteBlock(props: SiteBlockProps) {
  const { features, step, terrain, height = 600 } = props;
  const grid = terrain?.grid ?? undefined;
  const quality = usePrefs(p => p.quality);
  const budget = renderBudget(quality);
  const [exaggeration, setExaggeration] = useState(3);
  const [preset, setPreset] = useState<CamPreset>('iso');
  const [ortho, setOrtho] = useState(false);
  const [clip, setClip] = useState(1);
  const [underground, setUnderground] = useState(false);
  const [exploded, setExploded] = useState(false);
  const [labels, setLabels] = useState(true);
  const [trees, setTrees] = useState(true);
  const [projectView, setProjectView] = useState(0);
  const [night, setNight] = useState<'sim' | 'day' | 'night'>('sim');
  const [list, setList] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [hoverId, setHover] = useState<string>();
  const [focus, setFocus] = useState<{ id: string; n: number }>();
  const listed = useMemo(() => features.filter(f => f.properties.asset_type !== 'catchment' && f.properties.asset_type !== 'reservoir' && (!props.focusPhase || f.properties.phase_id === props.focusPhase))
    .sort((a, b) => a.properties.phase_id - b.properties.phase_id || a.properties.name.localeCompare(b.properties.name)), [features, props.focusPhase]);
  const frameRef = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(frameRef);
  const reduced = useReducedMotion();
  const frame = useMemo(() => frameFor(features, grid, exaggeration), [features, grid, exaggeration]);
  const levels = useMemo(() => waterLevels(features, step), [features, step]);
  const reservoirs = useMemo(() => features.filter(f => f.properties.asset_type === 'reservoir' && f.geometry.type === 'Polygon')
    .map(f => ({ f, ring: (f.geometry as { coordinates: number[][][] }).coordinates[0] as Ring, level: levels.get(f.properties.asset_code) ?? f.properties.elevation_m })), [features, levels]);
  // Reservoir levels change every hour; the terrain is re-flattened only when the level moves by more than a metre.
  const levelKey = reservoirs.map(r => Math.round(r.level)).join('|');
  const sample = useMemo(() => (frame ? sampleTerrain(frame, grid, reservoirs.map(r => ({ ring: r.ring, level: r.level }))) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [frame, grid, levelKey]);
  if (!frame || !sample) return <div className="grid h-[600px] place-items-center text-sm text-ink-3">No registry geometry for this version.</div>;
  const sun = sunAt(step);
  const isDay = night === 'day' ? true : night === 'night' ? false : sun.day;
  const frameloop = !onScreen ? 'never' : reduced ? 'demand' : 'always';
  const tool = (active: boolean) => `grid h-8 w-8 place-items-center rounded-lg border bg-panel/85 backdrop-blur transition-colors ${active ? 'border-accent text-accent' : 'border-line-strong text-ink-2 hover:border-accent hover:text-ink'}`;
  const span = Math.max(frame.width, frame.depth);
  return (
    <div ref={frameRef} className="relative overflow-hidden rounded-xl border border-line" style={{ height, background: isDay ? 'radial-gradient(120% 90% at 50% 0%, #252a32, #0b0c0f 72%)' : 'radial-gradient(120% 90% at 50% 0%, #141821, #050608 72%)' }}
      data-siteblock data-frameloop={frameloop}>
      <LabelLayerProvider>
      <Canvas frameloop={frameloop} shadows={budget.shadows} dpr={budget.dpr} gl={{ antialias: budget.antialias, localClippingEnabled: true, preserveDrawingBuffer: false }}
        onPointerMissed={() => props.onSelect(undefined)} aria-label="3D site block of the active project">
        {ortho ? <OrthographicCamera makeDefault zoom={900 / span} near={-2000} far={4000} position={[span, span, span]} />
          : <PerspectiveCamera makeDefault fov={36} near={0.5} far={span * 12} position={[span * 0.9, span * 0.7, span * 0.95]} />}
        <SpatialAudio owner="site" refDistance={span * 0.35} maxDistance={span * 4}>
          <Scene {...props} frame={frame} sample={sample} reservoirs={reservoirs} isDay={isDay} sunAngle={sun} clip={clip} underground={underground}
            exploded={exploded} labels={labels} trees={trees} particles={budget.particles} reduced={reduced} preset={preset} shadows={budget.shadows} projectView={projectView}
            hoverId={hoverId} setHover={setHover} showAll={list && showAll} focus={focus} />
        </SpatialAudio>
        {budget.bloom && !reduced && <EffectComposer multisampling={0}><Bloom intensity={isDay ? 0.35 : 0.9} luminanceThreshold={0.72} mipmapBlur /></EffectComposer>}
        <LabelProjector />
      </Canvas>
      <LabelOverlay />
      </LabelLayerProvider>

      {/* View controls */}
      <div className="absolute right-3 top-14 flex flex-col items-end gap-1.5 md:top-3">
        <div className="flex gap-1.5">
          {(['iso', 'top', 'front', 'side'] as CamPreset[]).map(p => (
            <button key={p} className={`${tool(preset === p)} w-auto px-2 text-[11px] font-medium capitalize`} onClick={() => setPreset(p)} aria-pressed={preset === p} title={`${p} view`}>{p === 'iso' ? 'Iso' : p}</button>
          ))}
          <button className={tool(ortho)} onClick={() => setOrtho(!ortho)} aria-pressed={ortho} aria-label="Orthographic camera" title="Orthographic / perspective"><Square size={14} /></button>
          <button className={`${tool(false)} border-accent text-accent`} onClick={() => setProjectView(n => n + 1)} aria-label="Project view" data-project-view
            title="Project view: frame the whole project site (reservoirs, plants, substation and supply)"><LocateFixed size={15} /></button>
        </div>
        <div className="flex gap-1.5">
          <button className={tool(underground)} onClick={() => setUnderground(!underground)} aria-pressed={underground} aria-label="Underground utility view" title="Underground: translucent terrain, buried pipelines"><Eye size={14} /></button>
          <button className={tool(exploded)} onClick={() => setExploded(!exploded)} aria-pressed={exploded} aria-label="Exploded view" title="Exploded: lift infrastructure layers"><Layers3 size={14} /></button>
          <button className={tool(trees)} onClick={() => setTrees(!trees)} aria-pressed={trees} aria-label="Vegetation" title="Illustrative vegetation"><TreePine size={14} /></button>
          <button className={tool(list)} onClick={() => setList(!list)} aria-pressed={list} aria-label="Components" title="List and highlight the selectable components"><ListTree size={14} /></button>
          <button className={tool(labels)} onClick={() => setLabels(!labels)} aria-pressed={labels} aria-label="Labels" title="Facility labels"><Tag size={14} /></button>
          <button className={tool(night !== 'sim')} onClick={() => setNight(night === 'sim' ? (isDay ? 'night' : 'day') : 'sim')} aria-label="Lighting" title={night === 'sim' ? 'Lighting follows simulated hour (click to override)' : 'Lighting override (click to follow simulation)'}>
            {isDay ? <Sun size={14} /> : <Moon size={14} />}</button>
        </div>
      </div>
      {list && <ComponentList title="Site block" testId="site" className="right-3 top-[6.5rem]" selected={props.selectedId} hovered={hoverId} onHover={setHover}
        onPick={id => { props.onSelect(id); setFocus(f => ({ id, n: (f?.n ?? 0) + 1 })); }} showAll={showAll} onShowAll={setShowAll}
        items={listed.map(f => ({ id: f.id, name: f.properties.name, tag: props.sourceIds[f.properties.asset_code] ?? f.properties.asset_code.split('-').pop()!,
          alarm: props.alarms.has(f.properties.asset_code), group: PHASE_GROUP[f.properties.phase_id] ?? `Phase ${f.properties.phase_id}` }))} />}
      <div className="absolute bottom-3 right-3 w-56 rounded-lg border border-line-strong bg-panel/85 p-2.5 text-[11px] text-ink-2 backdrop-blur">
        <label className="flex items-center justify-between gap-2"><span className="inline-flex items-center gap-1"><ScanLine size={12} />Cross-section</span><span className="tabular-nums text-ink-3">{clip >= 1 ? 'off' : `${Math.round(clip * 100)} %`}</span></label>
        <input type="range" min={0.05} max={1} step={0.01} value={clip} onChange={e => setClip(Number(e.target.value))} className="w-full" aria-label="Cross-section position" />
        <label className="mt-1 flex items-center justify-between gap-2"><span className="inline-flex items-center gap-1"><Rotate3d size={12} />Vertical ×{exaggeration}</span></label>
        <input type="range" min={1} max={6} step={1} value={exaggeration} onChange={e => setExaggeration(Number(e.target.value))} className="w-full" aria-label="Vertical exaggeration" />
      </div>
      <div className="absolute bottom-3 left-3 max-w-[460px] rounded-lg border border-line-strong bg-panel/85 px-3 py-2 text-[10.5px] leading-snug text-ink-3 backdrop-blur">
        <div className="mb-0.5 flex items-center gap-1.5 font-semibold text-ink-2"><Boxes size={12} className="text-accent" />Site block · {(frame.width * 0.1).toFixed(1)} × {(frame.depth * 0.1).toFixed(1)} km · vertical ×{exaggeration}</div>
        Terrain: {terrain?.source === 'project_dem' ? 'project DEM as uploaded' : terrain?.source === 'builtin_synthetic' ? 'synthetic HG-001 DEM' : 'flat slab (no DEM for this version)'}
        {sample.flattened ? '; reservoir footprints lowered below the simulated water level for display' : ''}. Water levels, flows, unit states, sun and rain follow the selected hour.
        Buildings, towers, plants, panels, trees and the cut faces are <b className="text-ink-2">illustrative</b>, not engineering dimensions.
      </div>
    </div>
  );
}

interface SceneProps extends SiteBlockProps {
  frame: SiteFrame; sample: TerrainSample; reservoirs: { f: AssetFeature; ring: Ring; level: number }[]; isDay: boolean; sunAngle: ReturnType<typeof sunAt>;
  clip: number; underground: boolean; exploded: boolean; labels: boolean; trees?: boolean; particles: number; reduced: boolean; preset: CamPreset; shadows: boolean;
  /** Increments to fly the camera to the whole-project framing. */
  projectView?: number;
  /** Illustrative glyph scale: equipment is drawn larger than life so it stays readable on a multi-kilometre block. */
  S?: number;
  /** Component list: shared hover, "highlight all" and fly-to request. */
  hoverId?: string; setHover?: (id?: string) => void; showAll?: boolean; focus?: { id: string; n: number };
}

const PHASE_GROUP: Record<number, string> = { 1: 'P1 · Watershed and reservoir', 2: 'P2 · Hydro and floating solar', 3: 'P3 · Transmission', 4: 'P4 · Water distribution and pumping' };

/** Ground position of a feature (point, line midpoint or polygon centroid) in scene units. */
function featurePoint(f: AssetFeature, frame: SiteFrame, sample: TerrainSample): THREE.Vector3 {
  const g = f.geometry;
  const [lon, lat] = g.type === 'Point' ? g.coordinates : g.type === 'LineString' ? g.coordinates[Math.floor(g.coordinates.length / 2)] : centroid(g.coordinates[0] as Ring);
  const [x, z] = toXZ(frame, lon, lat);
  return new THREE.Vector3(x, toY(frame, surfaceAt(frame, sample, lon, lat)), z);
}

/** Eases the orbit target to the requested component and moves the camera in, keeping the current viewing direction. */
function FocusFly({ p, controls }: { p: SceneProps; controls: RefObject<ComponentRef<typeof OrbitControls> | null> }) {
  const { camera, invalidate } = useThree();
  const goal = useRef<{ target: THREE.Vector3; position: THREE.Vector3; t: number } | null>(null);
  const span = Math.max(p.frame.width, p.frame.depth);
  useEffect(() => {
    const f = p.focus && p.features.find(x => x.id === p.focus!.id);
    const c = controls.current;
    if (!f || !c) return;
    const target = featurePoint(f, p.frame, p.sample);
    const dir = camera.position.clone().sub(c.target).normalize();
    goal.current = { target, position: target.clone().add(dir.multiplyScalar(span * 0.35)), t: p.reduced ? 1 : 0 };
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.focus?.n]);
  useFrame((_, dt) => {
    const g = goal.current, c = controls.current;
    if (!g || !c) return;
    g.t = Math.min(1, g.t + dt / 0.9);
    const k = g.t >= 1 ? 1 : 1 - Math.pow(1 - g.t, 3) * 0.9;
    c.target.lerp(g.target, k);
    camera.position.lerp(g.position, k);
    c.update();
    if (g.t >= 1) goal.current = null; else invalidate();
  });
  return null;
}

/** Flies to an oblique framing of every project asset (catchments excluded), fitted to the camera's field of view. */
function ProjectFly({ p, controls }: { p: SceneProps; controls: RefObject<ComponentRef<typeof OrbitControls> | null> }) {
  const { camera, invalidate, size } = useThree();
  const goal = useRef<{ target: THREE.Vector3; position: THREE.Vector3; t: number } | null>(null);
  useEffect(() => {
    if (!p.projectView || !controls.current) return;
    const pts: THREE.Vector3[] = [];
    for (const f of p.features) {
      // Facilities and reservoirs only: catchments, settlement zones and long lines would pull the framing out to the block edges.
      const t = f.properties.asset_type, g = f.geometry;
      if (t === 'catchment' || t === 'consumer' || g.type === 'LineString') continue;
      const coords = (g.type === 'Point' ? [g.coordinates] : g.type === 'Polygon' ? g.coordinates[0] : []) as number[][];
      for (const c of coords) { const [x, z] = toXZ(p.frame, c[0], c[1]); pts.push(new THREE.Vector3(x, toY(p.frame, surfaceAt(p.frame, p.sample, c[0], c[1])), z)); }
    }
    if (!pts.length) return;
    const sphere = new THREE.Sphere().setFromPoints(pts);
    const r = Math.max(sphere.radius, Math.max(p.frame.width, p.frame.depth) * 0.08);
    const vfov = camera instanceof THREE.PerspectiveCamera ? THREE.MathUtils.degToRad(camera.fov) : Math.PI / 5;
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * (size.width / Math.max(1, size.height)));
    const dist = Math.max(controls.current.minDistance * 1.05, (r * 1.25) / Math.tan(Math.min(vfov, hfov) / 2));
    const dir = new THREE.Vector3(0.62, 0.62, 0.78).normalize();
    goal.current = { target: sphere.center.clone(), position: sphere.center.clone().add(dir.multiplyScalar(dist)), t: p.reduced ? 1 : 0 };
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.projectView]);
  useFrame((_, dt) => {
    const g = goal.current, c = controls.current;
    if (!g || !c) return;
    g.t = Math.min(1, g.t + dt / 1.1);
    const k = g.t >= 1 ? 1 : 1 - Math.pow(1 - g.t, 3) * 0.9;
    c.target.lerp(g.target, k);
    camera.position.lerp(g.position, k);
    c.update();
    if (g.t >= 1) goal.current = null; else invalidate();
  });
  return null;
}

function Scene(p: SceneProps) {
  const { frame, sample, isDay, sunAngle, clip, preset } = p;
  const { gl, camera, invalidate } = useThree();
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const span = Math.max(frame.width, frame.depth);
  // Cross-section: one global clipping plane sweeping west → east.
  const plane = useMemo(() => new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), []);
  useEffect(() => {
    plane.constant = -frame.width / 2 + frame.width * clip;
    gl.clippingPlanes = clip >= 1 ? [] : [plane];
    invalidate();
  }, [clip, frame.width, gl, plane, invalidate]);
  // Camera presets.
  useLayoutEffect(() => {
    const d = span * 0.95;
    const pos: Record<CamPreset, [number, number, number]> = { iso: [d * 0.75, d * 0.6, d * 0.8], top: [0, d * 1.5, 0.001], front: [0, d * 0.28, d * 1.15], side: [d * 1.15, d * 0.28, 0] };
    camera.position.set(...pos[preset]);
    camera.lookAt(0, 0, 0);
    controls.current?.target.set(0, 0, 0);
    controls.current?.update();
    invalidate();
  }, [preset, camera, span, invalidate]);
  const sunPos = useMemo(() => {
    const r = span * 1.4;
    return new THREE.Vector3(Math.cos(sunAngle.azimuth) * r, Math.max(0.15, sunAngle.elevation) * r, -r * 0.35);
  }, [sunAngle, span]);
  const lift = p.exploded ? 6 * Math.max(1, span / 70) : 0;
  const q = { ...p, S: Math.max(1, span / 70) };
  return (
    <>
      {/* Atmospheric haze: thickens with the step's rainfall (simulated forcing), darker at night. */}
      <fog attach="fog" args={[isDay ? '#1c2026' : '#07080b', span * 1.3, span * Math.max(1.6, 4.2 - Math.min(2.4, (p.step?.rainfall_mm ?? 0) * 0.35))]} />
      <OrbitControls ref={controls} makeDefault enableDamping maxPolarAngle={Math.PI * 0.49} minDistance={span * 0.15} maxDistance={span * 4} />
      <FocusFly p={p} controls={controls} />
      <ProjectFly p={p} controls={controls} />
      <ambientLight intensity={isDay ? 0.55 : 0.5} color={isDay ? '#e8f0ff' : '#8090b4'} />
      <hemisphereLight args={[isDay ? '#cfe8ff' : '#3a4a6e', '#4a3a26', isDay ? 0.6 : 0.3]} />
      <directionalLight position={isDay ? sunPos : [span * -0.6, span, span * 0.4]} intensity={isDay ? 1.9 * Math.max(0.25, sunAngle.elevation) + 0.4 : 0.7} color={isDay ? (sunAngle.elevation < 0.3 ? '#ffc58a' : '#fff6e5') : '#a9b8e0'}
        castShadow={p.shadows} shadow-bias={-0.0004} shadow-normalBias={0.04} shadow-mapSize={[2048, 2048]} shadow-camera-left={-span} shadow-camera-right={span} shadow-camera-top={span} shadow-camera-bottom={-span} shadow-camera-far={span * 4} />
      <Terrain {...q} />
      <Water {...q} />
      <group position={[0, lift, 0]}><Infrastructure {...q} /></group>
      <group position={[0, lift * 2, 0]}><PowerLines {...q} /></group>
      {p.trees && <SiteFlora frame={p.frame} sample={p.sample} features={p.features} reservoirs={p.reservoirs} particles={p.particles} S={q.S} />}
      <Rain {...q} />
    </>
  );
}

/** DEM surface with hypsometric vertex colours, plus four strata walls and a base: the "physical model" slab. */
function Terrain({ frame, sample, underground, labels }: SceneProps) {
  const n = SEGMENTS + 1;
  const { top, walls, rim } = useMemo(() => {
    const geo = new THREE.PlaneGeometry(frame.width, frame.depth, SEGMENTS, SEGMENTS);
    geo.rotateX(-Math.PI / 2); // plane rows run north (−z) → south (+z), matching the sample order
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const span = Math.max(1, sample.maxM - sample.minM);
    const c = new THREE.Color();
    const ramp = RELIEF.map(h => new THREE.Color(h));
    for (let k = 0; k < pos.count; k++) {
      const z = sample.heights[k];
      pos.setY(k, toY(frame, z));
      const t = Math.min(0.999, Math.max(0, (z - sample.minM) / span)) * (ramp.length - 1);
      const i = Math.floor(t);
      c.copy(ramp[i]).lerp(ramp[i + 1], t - i);
      if (!sample.valid[k]) c.set('#6b6358');
      colors.set([c.r, c.g, c.b], k * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    // Strata walls: each edge as a strip from the surface down to the slab bottom, coloured in depth bands.
    const bottom = -frame.slabDepth;
    const edge = (idx: (t: number) => number, xz: (t: number) => [number, number]) => {
      const verts: number[] = [], cols: number[] = [], index: number[] = [];
      const tmp = new THREE.Color();
      for (let t = 0; t < n; t++) {
        const top = toY(frame, sample.heights[idx(t)]);
        const [x, zz] = xz(t);
        const levels = [top, top - 0.35, top - 1.2, (top + bottom) / 2, bottom + 1.2, bottom];
        levels.forEach((y, l) => { verts.push(x, y, zz); tmp.copy(STRATA[l]); cols.push(tmp.r, tmp.g, tmp.b); });
      }
      const L = 6;
      for (let t = 0; t < n - 1; t++) for (let l = 0; l < L - 1; l++) {
        const a = t * L + l, b = (t + 1) * L + l;
        index.push(a, b, a + 1, b, b + 1, a + 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
      g.setIndex(index); g.computeVertexNormals();
      return g;
    };
    const W = frame.width / 2, D = frame.depth / 2, step = (s: number) => s / SEGMENTS;
    const walls = [
      edge(t => t, t => [-W + frame.width * step(t), -D]), // north
      edge(t => SEGMENTS * n + t, t => [-W + frame.width * step(t), D]), // south
      edge(t => t * n, t => [-W, -D + frame.depth * step(t)]), // west
      edge(t => t * n + SEGMENTS, t => [W, -D + frame.depth * step(t)]), // east
    ];
    // Cut line along the top edge of the four faces (clockwise from the north-west corner).
    const rim: [number, number, number][] = [];
    const at = (k: number) => toY(frame, sample.heights[k]) + 0.03;
    for (let t = 0; t <= SEGMENTS; t++) rim.push([-W + frame.width * step(t), at(t), -D]);
    for (let t = 1; t <= SEGMENTS; t++) rim.push([W, at(t * n + SEGMENTS), -D + frame.depth * step(t)]);
    for (let t = SEGMENTS - 1; t >= 0; t--) rim.push([-W + frame.width * step(t), at(SEGMENTS * n + t), D]);
    for (let t = SEGMENTS - 1; t >= 0; t--) rim.push([-W, at(t * n), -D + frame.depth * step(t)]);
    return { top: geo, walls, rim };
  }, [frame, sample, n]);
  // Contour interval: a round number of metres giving about 14 lines over the block's relief; every 5th line is major.
  const interval = useMemo(() => {
    const raw = Math.max(1, sample.maxM - sample.minM) / 14;
    const metres = [1, 2, 5, 10, 20, 25, 50, 100, 200].find(v => v >= raw) ?? 500;
    return { metres, units: toY(frame, frame.base + metres) - toY(frame, frame.base) };
  }, [frame, sample]);
  const contours = useCallback((shader: { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string }) => {
    shader.uniforms.uHgInterval = { value: interval.units };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying float vHgY;\nvarying vec3 vHgP;\nvarying float vHgUp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHgY = position.y;\nvHgP = position;\nvHgUp = normal.y;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
        varying float vHgY;\nvarying vec3 vHgP;\nvarying float vHgUp;\nuniform float uHgInterval;
        float hgHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float hgNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hgHash(i), hgHash(i + vec2(1, 0)), f.x), mix(hgHash(i + vec2(0, 1)), hgHash(i + vec2(1, 1)), f.x), f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        // Vegetation mottle and bare rock on steep slopes (illustrative surface, not land-cover data).
        float hgN = hgNoise(vHgP.xz * 0.9) * 0.6 + hgNoise(vHgP.xz * 4.0) * 0.4;
        diffuseColor.rgb *= 0.82 + hgN * 0.32;
        float hgSteep = smoothstep(0.55, 0.82, 1.0 - clamp(vHgUp, 0.0, 1.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.46, 0.42, 0.38) * (0.85 + hgN * 0.3), hgSteep);`)
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>
        float hgC = vHgY / uHgInterval;
        float hgW = fwidth(hgC);
        float hgMinor = 1.0 - smoothstep(0.0, hgW * 1.1, abs(fract(hgC - 0.5) - 0.5));
        float hgMajor = 1.0 - smoothstep(0.0, hgW * 1.6, abs(fract(hgC / 5.0 - 0.5) - 0.5) * 5.0);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * 0.55, clamp(hgMinor * 0.22 + hgMajor * 0.4, 0.0, 0.5));`);
  }, [interval.units]);
  const W = frame.width / 2, D = frame.depth / 2, bottom = -frame.slabDepth;
  return (
    <group>
      <mesh geometry={top} receiveShadow castShadow>
        <meshStandardMaterial key={interval.metres} onBeforeCompile={contours} customProgramCacheKey={() => `hg-contour-${interval.metres}`}
          vertexColors roughness={0.92} metalness={0} transparent={underground} opacity={underground ? 0.28 : 1} depthWrite={!underground} side={THREE.DoubleSide} />
      </mesh>
      {walls.map((w, i) => <mesh key={i} geometry={w}><meshStandardMaterial vertexColors roughness={1} side={THREE.DoubleSide} transparent={underground} opacity={underground ? 0.35 : 1} /></mesh>)}
      <mesh position={[0, bottom - 0.01, 0]} rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={[frame.width, frame.depth]} /><meshStandardMaterial color="#2f2a26" side={THREE.DoubleSide} /></mesh>
      <Line points={rim} color={CUT_LINE} lineWidth={1.2} transparent opacity={0.45} />
      <Line points={[[-W, bottom, -D], [W, bottom, -D], [W, bottom, D], [-W, bottom, D], [-W, bottom, -D]]} color={CUT_LINE} lineWidth={1} transparent opacity={0.3} />
      {/* Blueprint floor: a measured grid under the model (one cell = 1 km). */}
      <gridHelper args={[Math.ceil(Math.max(frame.width, frame.depth) * 2.4 / 10) * 10, Math.ceil(Math.max(frame.width, frame.depth) * 2.4 / 10), '#3a4352', '#1d2129']} position={[0, bottom - 0.4, 0]} />
      {/* Elevation scale at the south-east corner: real DEM range of the block, and the contour interval. */}
      <Line points={[[W + 0.6, bottom, D + 0.6], [W + 0.6, toY(frame, sample.maxM), D + 0.6]]} color="#9aa3b2" lineWidth={1} />
      {labels && <>
        <Label3D position={[W + 0.6, toY(frame, sample.maxM), D + 0.6]}><div className="pointer-events-none whitespace-nowrap rounded-sm bg-black/60 px-1 font-mono text-[10px] text-slate-200">▲ {sample.maxM.toFixed(0)} m</div></Label3D>
        <Label3D position={[W + 0.6, toY(frame, sample.minM), D + 0.6]}><div className="pointer-events-none whitespace-nowrap rounded-sm bg-black/60 px-1 font-mono text-[10px] text-slate-300">{sample.minM.toFixed(0)} m · contours {interval.metres} m</div></Label3D>
      </>}
    </group>
  );
}

/** Reservoir surfaces at the engine's end-of-hour level (translucent, gently shimmering), plus spill cascades when the engine spills. */
function Water({ frame, reservoirs, step, reduced, sourceIds, labels, S }: SceneProps) {
  const mats = useRef<THREE.MeshPhysicalMaterial[]>([]);
  useFrame(({ clock }) => { if (!reduced) mats.current.forEach((m, i) => { if (m) m.emissiveIntensity = 0.12 + 0.05 * Math.sin(clock.elapsedTime * 1.4 + i); }); });
  return (
    <group>
      {reservoirs.map(({ f, ring, level }, i) => {
        const shape = new THREE.Shape(ring.map(([lon, lat]) => { const [x, z] = toXZ(frame, lon, lat); return new THREE.Vector2(x, -z); }));
        const upper = /RES001$/.test(f.properties.asset_code);
        const spill = upper ? step?.upper_spill_m3 ?? 0 : step?.lower_spill_m3 ?? 0;
        const [cx, cz] = toXZ(frame, ...centroid(ring));
        return (
          <group key={f.id}>
            <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, toY(frame, level), 0]}>
              <shapeGeometry args={[shape]} />
              <meshPhysicalMaterial ref={m => { if (m) mats.current[i] = m; }} color={upper ? '#1f6fb2' : '#1a8aa6'} emissive="#38bdf8" emissiveIntensity={0.12}
                transparent opacity={0.82} roughness={0.08} metalness={0.1} clearcoat={1} clearcoatRoughness={0.1} side={THREE.DoubleSide} />
            </mesh>
            {labels && <Label3D position={[cx, toY(frame, level) + 2.2 * (S ?? 1), cz]}>
              <div className="pointer-events-none whitespace-nowrap rounded-md border border-sky-400/40 bg-[#0e1014]/85 px-2 py-1 text-[11px] text-sky-100 shadow">
                <b>{sourceIds[f.properties.asset_code] ?? f.properties.name}</b> · {level.toFixed(1)} m{spill > 0 ? ` · spilling ${(spill / 3600).toFixed(1)} m³/s` : ''}
              </div></Label3D>}
          </group>
        );
      })}
    </group>
  );
}

const centroid = (ring: Ring): [number, number] => { const pts = ring.slice(0, -1); return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length]; };

/** Registry assets: facilities, units, plants, tanks, consumers, floating solar and pipelines, each at its own geometry. */
function Infrastructure(p: SceneProps) {
  const { frame, sample, features, step, selectedId, onSelect, sourceIds, alarms, labels, reservoirs, isDay } = p;
  const S = p.S ?? 1;
  const [ownHover, setOwnHover] = useState<string>();
  const hover = p.setHover ? p.hoverId : ownHover;
  const setHover = p.setHover ?? setOwnHover;
  const ground = (lon: number, lat: number) => toY(frame, surfaceAt(frame, sample, lon, lat));
  const pick = (id: string) => (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); onSelect(id); };
  const over = (id: string) => (e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); setHover(id); document.body.style.cursor = 'pointer'; };
  const out = () => { setHover(undefined); document.body.style.cursor = 'default'; };
  const hoverF = features.find(f => f.id === hover);
  const tipPos = (f?: AssetFeature): [number, number, number] => {
    if (!f) return [0, -999, 0];
    const g = f.geometry;
    const [lon, lat] = g.type === 'Point' ? g.coordinates : g.type === 'LineString' ? g.coordinates[Math.floor(g.coordinates.length / 2)] : centroid(g.coordinates[0] as Ring);
    const [x, z] = toXZ(frame, lon, lat);
    return [x, ground(lon, lat) + 4 * S, z];
  };
  const solarFrac = (() => { const ac = features.filter(f => f.properties.asset_type === 'solar').reduce((a, f) => a + Number(f.properties.design_parameters.ac_capacity_w ?? 0), 0); return ac > 0 ? Math.min(1, (step?.solar_ac_w ?? 0) / ac) : (step?.solar_ac_w ?? 0) > 0 ? 0.6 : 0; })();
  return (
    <group>
      {features.map(f => {
        const pr = f.properties, g = f.geometry, code = pr.asset_code;
        const color = PHASE_COLOR[pr.phase_id];
        const sel = f.id === selectedId, hov = f.id === hover, alarm = alarms.has(code);
        const ring = sel ? '#22d3ee' : alarm ? '#f43f5e' : hov ? '#e2e8f0' : p.showAll ? '#8ea2ff' : undefined;
        const lit = sel || hov || !!p.showAll;
        const handlers = { onClick: pick(f.id), onPointerOver: over(f.id), onPointerOut: out };
        if (pr.asset_type === 'catchment' || pr.asset_type === 'reservoir') return null;
        if (p.focusPhase && pr.phase_id !== p.focusPhase) return null;
        if (g.type === 'LineString') return <Pipeline key={f.id} f={f} frame={frame} ground={ground} step={step} sel={lit} reduced={p.reduced} handlers={handlers} underground={p.underground} S={S} />;
        if (g.type === 'Polygon') {
          const ring2 = g.coordinates[0] as Ring;
          if (pr.asset_type === 'solar') return <SolarBlock key={f.id} ring={ring2} frame={frame} level={reservoirs.find(r => pointInRing(...centroid(ring2), r.ring))?.level} ground={ground} frac={solarFrac} sel={lit} handlers={handlers} />;
          if (pr.asset_type === 'consumer') return /AZN/.test(code) ? <Fields key={f.id} ring={ring2} frame={frame} ground={ground} seed={hash(code)} sel={lit} handlers={handlers} />
            : <Town key={f.id} ring={ring2} frame={frame} ground={ground} seed={hash(code)} isDay={isDay} sel={lit} handlers={handlers} served={servedFrac(step)} S={S} />;
          return null;
        }
        const [lon, lat] = g.coordinates;
        const [x, z] = toXZ(frame, lon, lat);
        const y = ground(lon, lat);
        return (
          <group key={f.id} position={[x, y, z]} {...handlers}>
            <AudioAnchor code={code} />
            <group scale={S}>
              <AssetGlyph type={pr.asset_type} code={code} color={color} step={step} isDay={isDay} />
              {ring && <mesh position={[0, 0.05, 0]} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[0.9, 1.15, 32]} /><meshBasicMaterial color={ring} transparent opacity={0.95} /></mesh>}
            </group>
            {labels && LABELLED.test(code) && <Label3D position={[0, 2.6 * S, 0]}>
              <div className={`pointer-events-none whitespace-nowrap rounded border px-1.5 py-0.5 text-[10.5px] shadow ${alarm ? 'border-rose-400/70 bg-rose-950/85 text-rose-100' : 'border-white/15 bg-[#0e1014]/80 text-slate-100'}`}>{sourceIds[code] ?? pr.name}</div>
            </Label3D>}
          </group>
        );
      })}
      {/* One tooltip, always mounted (keeps a stable overlay node while hovering). */}
      <Label3D position={tipPos(hoverF)} z={30} style={{ display: hoverF && step ? 'block' : 'none' }}>
        {hoverF && step && <div className="pointer-events-none w-56 rounded-lg border border-white/15 bg-[#0e1014]/92 p-2 text-[11px] text-slate-200 shadow-xl">
          <div className="font-semibold text-white">{sourceIds[hoverF.properties.asset_code] ?? hoverF.properties.asset_code}</div>
          <div className="mb-1 text-slate-400">{hoverF.properties.name}</div>
          {liveValues(hoverF.properties.asset_code, step).slice(0, 5).map(([k, v]) => <div key={k} className="flex justify-between gap-3"><span className="text-slate-400">{k}</span><span className="tabular-nums">{v}</span></div>)}
        </div>}
      </Label3D>
    </group>
  );
}

const LABELLED = /(HPS001|SPP001|SUB001|RPS001|WTP001|GRD001|IND001)$/;
const hash = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
const servedFrac = (s?: Step) => { if (!s) return 1; const d = Object.values(s.load_demand_w ?? {}).reduce((a, b) => a + b, 0); const u = Object.values(s.load_unserved_w ?? {}).reduce((a, b) => a + b, 0); return d > 0 ? 1 - u / d : 1; };
type Handlers = { onClick: (e: ThreeEvent<MouseEvent>) => void; onPointerOver: (e: ThreeEvent<PointerEvent>) => void; onPointerOut: () => void };

/** Illustrative shape per asset type; motion and glow follow the engine state of that unit at this hour. */
export function AssetGlyph({ type, code, color, step, isDay }: { type: string; code: string; color: string; step?: Step; isDay: boolean }) {
  const spin = useRef<THREE.Group>(null);
  const unit = Number(code.match(/(\d{3})$/)?.[1] ?? 1) - 1;
  const running = type === 'turbine' ? (step?.hydro_unit_power_w?.[unit] ?? 0) > 0 : type === 'pump' ? (step?.pump_unit_flow_m3_s?.[unit] ?? 0) > 0 : false;
  useFrame((_, dt) => { if (spin.current && running) spin.current.rotation.y += dt * 4; });
  const glow = !isDay ? 0.6 : 0.05;
  switch (type) {
    case 'facility': return (<group><mesh castShadow position={[0, 0.7, 0]}><boxGeometry args={[1.8, 1.4, 1.2]} /><meshStandardMaterial color="#cbd5e1" roughness={0.6} /></mesh>
      <mesh position={[0, 1.45, 0]}><boxGeometry args={[1.9, 0.1, 1.3]} /><meshStandardMaterial color={color} emissive={color} emissiveIntensity={glow} /></mesh></group>);
    case 'turbine': case 'pump': return (<group ref={spin}><mesh castShadow position={[0, 0.5, 0]}><cylinderGeometry args={[0.45, 0.55, 1, 20]} /><meshStandardMaterial color={running ? (type === 'pump' ? '#f97316' : '#22c55e') : '#64748b'} emissive={running ? (type === 'pump' ? '#f97316' : '#22c55e') : '#000'} emissiveIntensity={running ? 0.6 : 0} metalness={0.5} roughness={0.35} /></mesh>
      <mesh position={[0.3, 1.02, 0]}><boxGeometry args={[0.5, 0.08, 0.12]} /><meshStandardMaterial color="#e2e8f0" /></mesh></group>);
    case 'treatment': return (<group>{[[-0.5, 0], [0.5, 0.2], [0, -0.6]].map(([x, z], i) => <mesh key={i} castShadow position={[x, 0.25, z]}><cylinderGeometry args={[0.42, 0.42, 0.5, 24]} /><meshStandardMaterial color="#94a3b8" /></mesh>)}
      {[[-0.5, 0], [0.5, 0.2], [0, -0.6]].map(([x, z], i) => <mesh key={`w${i}`} position={[x, 0.51, z]} rotation={[-Math.PI / 2, 0, 0]}><circleGeometry args={[0.38, 24]} /><meshStandardMaterial color="#2a7fb8" emissive="#38bdf8" emissiveIntensity={0.15} /></mesh>)}</group>);
    case 'tank': return <mesh castShadow position={[0, 0.45, 0]}><cylinderGeometry args={[0.5, 0.5, 0.9, 24]} /><meshStandardMaterial color="#9fb3c8" metalness={0.3} roughness={0.5} /></mesh>;
    case 'transformer': case 'bus': case 'feeder': return <mesh castShadow position={[0, 0.35, 0]}><boxGeometry args={[0.6, 0.7, 0.5]} /><meshStandardMaterial color="#a78bfa" emissive="#a78bfa" emissiveIntensity={glow * 0.6} /></mesh>;
    case 'grid': return <Tower h={3.4} />;
    case 'spillway': return <mesh position={[0, 0.25, 0]}><boxGeometry args={[1.2, 0.5, 0.4]} /><meshStandardMaterial color="#9ca3af" /></mesh>;
    case 'monitoring_station': return (<group><mesh position={[0, 0.6, 0]}><cylinderGeometry args={[0.04, 0.04, 1.2, 6]} /><meshStandardMaterial color="#cbd5e1" /></mesh>
      <mesh position={[0, 1.25, 0]}><sphereGeometry args={[0.1, 10, 10]} /><meshStandardMaterial color={color} emissive={color} emissiveIntensity={1.2} /></mesh></group>);
    case 'consumer': return (<group>{[0, 1, 2].map(i => <mesh key={i} castShadow position={[i * 0.7 - 0.7, 0.5 + i * 0.15, 0]}><boxGeometry args={[0.6, 1 + i * 0.3, 0.8]} /><meshStandardMaterial color="#94a3b8" emissive="#fde68a" emissiveIntensity={isDay ? 0 : 0.35} /></mesh>)}
      <mesh position={[1, 1.4, 0.3]}><cylinderGeometry args={[0.08, 0.1, 1.6, 8]} /><meshStandardMaterial color="#64748b" /></mesh></group>);
    default: return <mesh castShadow position={[0, 0.3, 0]}><boxGeometry args={[0.6, 0.6, 0.6]} /><meshStandardMaterial color={color} /></mesh>;
  }
}

function Tower({ h }: { h: number }) {
  return (<group><mesh position={[0, h / 2, 0]}><cylinderGeometry args={[0.05, 0.22, h, 4]} /><meshStandardMaterial color="#cbd5e1" wireframe /></mesh>
    <mesh position={[0, h - 0.2, 0]}><boxGeometry args={[1.2, 0.06, 0.06]} /><meshStandardMaterial color="#cbd5e1" /></mesh></group>);
}

/** Pipeline tube along its registry route; flow beads move at a speed proportional to the engine's flow this hour. */
function Pipeline({ f, frame, ground, step, sel, reduced, handlers, underground, S }: { f: AssetFeature; frame: SiteFrame; ground: (lon: number, lat: number) => number; step?: Step; sel: boolean; reduced: boolean; handlers: Handlers; underground: boolean; S: number }) {
  const pump = /RPL/.test(f.properties.asset_code);
  const flow = pump ? step?.pump_flow_m3_s ?? 0 : step?.hydro_flow_m3_s ?? 0;
  const beads = useRef<THREE.InstancedMesh>(null);
  const curve = useMemo(() => {
    const coords = (f.geometry as { coordinates: number[][] }).coordinates;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < coords.length - 1; i++) for (let k = 0; k < 8; k++) {
      const t = k / 8, lon = coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t, lat = coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t;
      const [x, z] = toXZ(frame, lon, lat);
      pts.push(new THREE.Vector3(x, ground(lon, lat) + (underground ? -0.6 * S : 0.25 * S), z));
    }
    const last = coords[coords.length - 1]; const [x, z] = toXZ(frame, last[0], last[1]);
    pts.push(new THREE.Vector3(x, ground(last[0], last[1]) + (underground ? -0.6 * S : 0.25 * S), z));
    // Penstock runs upper → lower, return pipeline lower → upper: orient so beads travel in the flow direction.
    return new THREE.CatmullRomCurve3(pts);
  }, [f, frame, ground, underground, S]);
  const N = 24;
  useFrame(({ clock }) => {
    const m = beads.current;
    if (!m) return;
    const speed = flow > 0 ? 0.04 + Math.min(0.25, flow / 120) : 0;
    const o = new THREE.Object3D();
    for (let i = 0; i < N; i++) {
      const t = ((i / N + (reduced ? 0 : clock.elapsedTime * speed)) % 1);
      o.position.copy(curve.getPointAt(pump ? 1 - t : t)); o.scale.setScalar(flow > 0 ? 1 : 0); o.updateMatrix(); m.setMatrixAt(i, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  });
  const color = pump ? '#f97316' : '#38bdf8';
  return (
    <group {...handlers}>
      <mesh><tubeGeometry args={[curve, 200, (sel ? 0.28 : 0.18) * S * 0.7, 8, false]} /><meshStandardMaterial color={sel ? '#22d3ee' : '#64748b'} metalness={0.6} roughness={0.35} /></mesh>
      <instancedMesh ref={beads} args={[undefined, undefined, N]}><sphereGeometry args={[0.24 * S * 0.7, 8, 8]} /><meshStandardMaterial color={color} emissive={color} emissiveIntensity={1.6} /></instancedMesh>
    </group>
  );
}

/** Floating solar block: panel rows inside the registry polygon, floating on the reservoir; glow follows simulated AC output. */
function SolarBlock({ ring, frame, level, ground, frac, sel, handlers }: { ring: Ring; frame: SiteFrame; level?: number; ground: (lon: number, lat: number) => number; frac: number; sel: boolean; handlers: Handlers }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const cells = useMemo(() => {
    const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
    const out: [number, number][] = [];
    const nx = 7, ny = 5;
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
      const lon = Math.min(...xs) + (Math.max(...xs) - Math.min(...xs)) * (i + 0.5) / nx, lat = Math.min(...ys) + (Math.max(...ys) - Math.min(...ys)) * (j + 0.5) / ny;
      if (pointInRing(lon, lat, ring)) out.push([lon, lat]);
    }
    return out;
  }, [ring]);
  useLayoutEffect(() => {
    const m = mesh.current; if (!m) return;
    const o = new THREE.Object3D();
    cells.forEach(([lon, lat], i) => {
      const [x, z] = toXZ(frame, lon, lat);
      o.position.set(x, (level !== undefined ? toY(frame, level) : ground(lon, lat)) + 0.08, z); o.rotation.set(-0.35, 0, 0); o.updateMatrix(); m.setMatrixAt(i, o.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
  }, [cells, frame, level, ground]);
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, cells.length]} {...handlers}>
      <boxGeometry args={[0.32, 0.03, 0.2]} />
      <meshStandardMaterial color={sel ? '#22d3ee' : '#1e3a8a'} metalness={0.8} roughness={0.18} emissive="#fbbf24" emissiveIntensity={0.05 + frac * 0.45} />
    </instancedMesh>
  );
}

/** Agricultural zone: draped field tiles inside the registry polygon (crop colours illustrative). */
function Fields({ ring, frame, ground, seed, sel, handlers }: { ring: Ring; frame: SiteFrame; ground: (lon: number, lat: number) => number; seed: number; sel: boolean; handlers: Handlers }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const pts = useMemo(() => scatter(ring, 60, seed), [ring, seed]);
  useLayoutEffect(() => {
    const m = mesh.current; if (!m) return;
    const o = new THREE.Object3D(), r = rng(seed), c = new THREE.Color();
    pts.forEach(([lon, lat], i) => {
      const [x, z] = toXZ(frame, lon, lat);
      o.position.set(x, ground(lon, lat) + 0.06, z); o.rotation.set(-Math.PI / 2, 0, r() * 0.6); o.updateMatrix(); m.setMatrixAt(i, o.matrix);
      m.setColorAt(i, c.set(['#4d7c0f', '#65a30d', '#a3a635', '#3f6212'][Math.floor(r() * 4)]));
    });
    m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [pts, frame, ground, seed]);
  return <instancedMesh ref={mesh} args={[undefined, undefined, pts.length]} {...handlers}><planeGeometry args={[1.1, 0.8]} /><meshStandardMaterial color={sel ? '#67e8f9' : '#ffffff'} side={THREE.DoubleSide} roughness={1} /></instancedMesh>;
}

/** Municipal zone: illustrative buildings; at night windows light in proportion to electricity actually served. */
function Town({ ring, frame, ground, seed, isDay, sel, handlers, served, S }: { ring: Ring; frame: SiteFrame; ground: (lon: number, lat: number) => number; seed: number; isDay: boolean; sel: boolean; handlers: Handlers; served: number; S: number }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const pts = useMemo(() => scatter(ring, 34, seed), [ring, seed]);
  useLayoutEffect(() => {
    const m = mesh.current; if (!m) return;
    const o = new THREE.Object3D(), r = rng(seed);
    pts.forEach(([lon, lat], i) => {
      const [x, z] = toXZ(frame, lon, lat); const k = Math.sqrt(S), h = (0.3 + r() * 0.9) * k;
      o.position.set(x, ground(lon, lat) + h / 2, z); o.scale.set((0.45 + r() * 0.3) * k, h, (0.45 + r() * 0.3) * k); o.rotation.set(0, r() * Math.PI, 0); o.updateMatrix(); m.setMatrixAt(i, o.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
  }, [pts, frame, ground, seed, S]);
  return <instancedMesh ref={mesh} args={[undefined, undefined, pts.length]} castShadow {...handlers}><boxGeometry args={[1, 1, 1]} />
    <meshStandardMaterial color={sel ? '#67e8f9' : '#cbd5e1'} roughness={0.7} emissive="#fcd34d" emissiveIntensity={isDay ? 0 : 0.55 * served} /></instancedMesh>;
}

/** Overhead lines between registry assets joined by electrical connections; glow follows the simulated power flow. */
function PowerLines({ frame, sample, features, connections, step, focusPhase, S = 1 }: SceneProps) {
  const byCode = useMemo(() => new Map(features.filter(f => !focusPhase || f.properties.phase_id === focusPhase).map(f => [f.properties.asset_code, f])), [features, focusPhase]);
  const lines = useMemo(() => connections.filter(c => c.type === 'electrical_connects').flatMap(c => {
    const a = byCode.get(c.source), b = byCode.get(c.target);
    if (!a || !b || a.geometry.type !== 'Point' || b.geometry.type !== 'Point') return [];
    const [ax, az] = toXZ(frame, a.geometry.coordinates[0], a.geometry.coordinates[1]);
    const [bx, bz] = toXZ(frame, b.geometry.coordinates[0], b.geometry.coordinates[1]);
    if (Math.hypot(bx - ax, bz - az) < 1.5) return [];
    const ya = toY(frame, surfaceAt(frame, sample, a.geometry.coordinates[0], a.geometry.coordinates[1])) + 2.4 * S;
    const yb = toY(frame, surfaceAt(frame, sample, b.geometry.coordinates[0], b.geometry.coordinates[1])) + 2.4 * S;
    const pts = Array.from({ length: 24 }, (_, i) => { const t = i / 23; return new THREE.Vector3(ax + (bx - ax) * t, ya + (yb - ya) * t - Math.sin(t * Math.PI) * 0.8 * S, az + (bz - az) * t); });
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#64748b', transparent: true, opacity: 0.5 }));
    return [{ key: `${c.source}>${c.target}`, c, line, a: [ax, ya - 2.4 * S, az] as [number, number, number], b: [bx, yb - 2.4 * S, bz] as [number, number, number] }];
  }), [connections, byCode, frame, sample, S]);
  useEffect(() => () => lines.forEach(l => { l.line.geometry.dispose(); (l.line.material as THREE.Material).dispose(); }), [lines]);
  // Restyle in place each hour: energised lines glow by the simulated power flow.
  useEffect(() => {
    for (const l of lines) {
      const f = step ? linkFlow(l.c.source, l.c.target, l.c.type, step) : null;
      const level = f ? activity(f) : 0;
      const m = l.line.material as THREE.LineBasicMaterial;
      m.color.set(level > 0 ? '#fde047' : '#64748b'); m.opacity = level > 0 ? 0.6 + 0.4 * level : 0.5;
    }
  }, [lines, step]);
  return (
    <group>
      {lines.map(l => (
        <group key={l.key}>
          <primitive object={l.line} />
          <group position={l.a} scale={S}><Tower h={2.4} /></group>
          <group position={l.b} scale={S}><Tower h={2.4} /></group>
        </group>
      ))}
    </group>
  );
}

/** Rain streaks only when the engine step has rainfall; density scales with rainfall_mm and the quality preset. */
function Rain({ frame, step, particles, reduced }: SceneProps) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const mm = step?.rainfall_mm ?? 0;
  const count = mm > 0 ? Math.round(Math.min(2500, 300 + mm * 120) * particles) : 0;
  const seeds = useMemo(() => { const r = rng(3); return Array.from({ length: 2500 }, () => [r(), r(), r()]); }, []);
  const top = 40;
  useFrame(({ clock }) => {
    const m = mesh.current; if (!m || !count) return;
    const o = new THREE.Object3D(), t = reduced ? 0 : clock.elapsedTime;
    for (let i = 0; i < count; i++) {
      const [a, b, c] = seeds[i];
      o.position.set((a - 0.5) * frame.width, top - ((c * top + t * 28) % top), (b - 0.5) * frame.depth); o.updateMatrix(); m.setMatrixAt(i, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  });
  if (!count) return null;
  return <instancedMesh ref={mesh} args={[undefined, undefined, count]}><boxGeometry args={[0.02, 0.6, 0.02]} /><meshBasicMaterial color="#9cc8ff" transparent opacity={0.45} /></instancedMesh>;
}
