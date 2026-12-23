import { useEffect, useMemo, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { SkipForward, Waves } from 'lucide-react';
import { useActiveProjectName, useAssets, useRuns, useSteps, useTerrain } from '../api.ts';
import { useApp } from '../store.ts';
import { PHASE_COLOR, PHASE_NAME } from '../lib/gisStyle.ts';
import { reducedMotion, usePrefs } from '../lib/preferences.ts';
import type { AssetFeature } from '../lib/types.ts';
import { hillshadeDataUrl } from '../lib/demImagery.ts';

/**
 * U4 cinematic introduction: logo → Earth from space → India → the active project's own location → phases revealed in
 * order (P1 water, P2 generation, P3 grid, P4 distribution) → hand-over to the workspace. The globe uses Cesium's bundled
 * Natural Earth II imagery (served locally, no network). The progress bar counts real requests (registry, terrain, runs,
 * steps); nothing is a timed fake. Skip is always available; reduced motion shows a static card and continues at once.
 */
export default function Intro({ onDone }: { onDone: () => void }) {
  const container = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState(0);
  const stageRef = useRef(0);
  stageRef.current = stage;
  const [caption, setCaption] = useState<string>('');
  const reduced = reducedMotion();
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
  const progress = tasks.filter(t => t.done).length / tasks.length;
  const ready = progress === 1;
  const site = useMemo(() => siteOf(assets.data?.features ?? []), [assets.data]);
  const finish = useRef(onDone);
  finish.current = onDone;

  // Reduced motion: no flight. Wait for real data (or Skip), then continue.
  useEffect(() => { if (reduced && ready) { const t = setTimeout(() => finish.current(), 600); return () => clearTimeout(t); } }, [reduced, ready]);

  useEffect(() => {
    if (reduced || !container.current) return;
    const v = new Cesium.Viewer(container.current, {
      baseLayer: false, baseLayerPicker: false, geocoder: false, timeline: false, animation: false, homeButton: false, sceneModePicker: false,
      navigationHelpButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false, requestRenderMode: false,
    });
    (v.cesiumWidget.creditContainer as HTMLElement).style.display = 'none';
    v.scene.backgroundColor = Cesium.Color.fromCssColorString('#02050b');
    v.scene.globe.baseColor = Cesium.Color.fromCssColorString('#0b1a2c');
    v.scene.globe.showGroundAtmosphere = true;
    if (v.scene.skyAtmosphere) { v.scene.skyAtmosphere.show = true; v.scene.skyAtmosphere.hueShift = -0.05; v.scene.skyAtmosphere.brightnessShift = 0.1; }
    v.scene.globe.enableLighting = false;
    void Cesium.TileMapServiceImageryProvider.fromUrl(Cesium.buildModuleUrl('Assets/Textures/NaturalEarthII')).then(p => {
      if (!v.isDestroyed()) { const l = v.imageryLayers.addImageryProvider(p); l.brightness = 0.75; l.saturation = 0.8; }
    }).catch(() => undefined);
    v.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(20, 10, 26_000_000) });
    const spin = v.clock.onTick.addEventListener(() => { if (stageRef.current <= 1) v.scene.camera.rotate(Cesium.Cartesian3.UNIT_Z, 0.0009); });
    viewer.current = v;
    return () => { spin(); v.destroy(); viewer.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced]);
  const viewer = useRef<Cesium.Viewer | null>(null);

  // Choreography: India once the globe is up, the site once the registry is known, then phases one by one.
  useEffect(() => {
    const v = viewer.current;
    if (reduced || !v) return;
    let cancelled = false;
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
    const fly = (lon: number, lat: number, h: number, seconds: number, pitch = -90, heading = 0) => new Promise<void>(res => v.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(lon, lat, h), orientation: { heading: Cesium.Math.toRadians(heading), pitch: Cesium.Math.toRadians(pitch), roll: 0 },
      duration: seconds, easingFunction: Cesium.EasingFunction.QUADRATIC_IN_OUT, complete: () => res(), cancel: () => res() }));
    (async () => {
      setStage(1); setCaption('Earth · water and energy are one system');
      await wait(1400); if (cancelled) return;
      setStage(2); setCaption('India');
      await fly(78.9, 21.5, 6_500_000, 2.6); if (cancelled) return;
      while (!site && !cancelled) await wait(200);
      if (cancelled || !site) return;
      setStage(3); setCaption(`Zoomed into ${project ?? 'the active project'}`);
      // Beam from orbit to the site.
      v.entities.add({ polyline: { positions: Cesium.Cartesian3.fromDegreesArrayHeights([site.lon, site.lat, 0, site.lon + 4, site.lat + 3, 1_200_000]), width: 2,
        material: new Cesium.PolylineGlowMaterialProperty({ glowPower: 0.3, color: Cesium.Color.fromCssColorString('#22d3ee').withAlpha(0.8) }) } });
      v.entities.add({ position: Cesium.Cartesian3.fromDegrees(site.lon, site.lat), ellipse: { semiMajorAxis: site.radius * 1.6, semiMinorAxis: site.radius * 1.6,
        material: Cesium.Color.fromCssColorString('#22d3ee').withAlpha(0.12), outline: true, outlineColor: Cesium.Color.fromCssColorString('#22d3ee') } });
      // The version DEM as a hillshade at site scale (Natural Earth is world-scale only).
      const g = terrainRef.current;
      const url = g ? hillshadeDataUrl(g) : undefined;
      if (url && g) void Cesium.SingleTileImageryProvider.fromUrl(url, { rectangle: Cesium.Rectangle.fromDegrees(g.west, g.south, g.east, g.north) })
        .then(p => { if (!v.isDestroyed()) v.imageryLayers.addImageryProvider(p).alpha = 0.9; }).catch(() => undefined);
      await new Promise<void>(res => v.camera.flyToBoundingSphere(new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(site.lon, site.lat), site.radius), {
        offset: new Cesium.HeadingPitchRange(Cesium.Math.toRadians(15), Cesium.Math.toRadians(-52), site.radius * 3.4), duration: 3.2, complete: () => res(), cancel: () => res() }));
      if (cancelled) return;
      for (const phase of [1, 2, 3, 4]) {
        setStage(3 + phase); setCaption(`P${phase} · ${PHASE_NAME[phase]}`);
        for (const f of site.byPhase[phase] ?? []) addFeature(v, f, PHASE_COLOR[phase]);
        await wait(1100); if (cancelled) return;
      }
      setStage(8); setCaption('Entering the operational workspace');
      while (!cancelled && !readyRef.current) await wait(200);
      await wait(500);
      if (!cancelled) finish.current();
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced, !!site]);
  const terrainRef = useRef(terrain.data?.grid ?? undefined);
  terrainRef.current = terrain.data?.grid ?? undefined;
  const readyRef = useRef(ready);
  readyRef.current = ready;

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.key === 'Enter') finish.current(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  return (
    <div className="fixed inset-0 z-[90] overflow-hidden bg-[#02050b] text-white" role="dialog" aria-label="HydroGrid AI introduction">
      {!reduced && <div ref={container} className="absolute inset-0 transition-opacity duration-1000" style={{ opacity: stage >= 1 ? 1 : 0 }} />}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_50%_at_50%_45%,transparent,rgba(2,5,11,0.75))]" />
      {/* Logo with orbiting particle */}
      <div className={`absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center transition-all duration-1000 ${stage >= 3 ? 'pointer-events-none -translate-y-[40vh] scale-50 opacity-60' : stage >= 2 ? 'pointer-events-none -translate-y-[38vh] scale-75 opacity-90' : ''}`}>
        <div className="relative grid h-20 w-20 place-items-center rounded-3xl bg-gradient-to-br from-cyan-400 via-sky-500 to-blue-700 shadow-[0_0_60px_-6px_rgba(34,211,238,0.7)]">
          <Waves size={40} />
          {!reduced && <span className="intro-orbit absolute inset-[-18px] rounded-full" aria-hidden><span className="absolute left-1/2 top-0 h-2 w-2 -translate-x-1/2 rounded-full bg-cyan-200 shadow-[0_0_12px_4px_rgba(103,232,249,0.8)]" /></span>}
        </div>
        <h1 className="mt-5 text-3xl font-semibold tracking-tight">HydroGrid <span className="text-gradient">AI</span></h1>
        <p className="mt-1 text-sm text-slate-300">Water–energy digital twin · simulated, never actuating</p>
      </div>
      {/* Caption */}
      {caption && stage >= 1 && (
        <div key={caption} className="hg-rise absolute bottom-[22vh] left-1/2 -translate-x-1/2 text-center">
          <div className="font-display text-2xl italic tracking-wide text-white/95 drop-shadow-[0_2px_12px_rgba(0,0,0,0.8)] md:text-3xl">{caption}</div>
        </div>
      )}
      {/* Real loading progress */}
      <div className="absolute bottom-10 left-1/2 w-[min(520px,86vw)] -translate-x-1/2">
        <div className="mb-1.5 flex justify-between text-[11px] text-slate-400">
          <span>{ready ? 'Twin data loaded' : `Loading ${tasks.find(t => !t.done)?.label.toLowerCase()}…`}</span>
          <span className="tabular-nums">{tasks.filter(t => t.done).length}/{tasks.length}</span>
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={tasks.length} aria-valuenow={tasks.filter(t => t.done).length}>
          <div className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-[width] duration-500" style={{ width: `${progress * 100}%` }} />
        </div>
      </div>
      <button onClick={() => finish.current()} className="absolute right-5 top-5 inline-flex items-center gap-2 rounded-full border border-white/20 bg-black/40 px-4 py-2 text-sm text-white/90 backdrop-blur hover:bg-white/10" autoFocus>
        Skip intro <SkipForward size={15} />
      </button>
      <p className="absolute bottom-3 left-1/2 -translate-x-1/2 text-[10px] text-slate-500">Globe imagery: Natural Earth II (bundled with CesiumJS). Site geometry from the active project registry.</p>
    </div>
  );
}

/** Site centre and extent from the registry (no fixed coordinates), and its assets grouped by phase. */
function siteOf(features: AssetFeature[]) {
  const pts: number[][] = [];
  const byPhase: Record<number, AssetFeature[]> = {};
  for (const f of features) {
    if (f.properties.asset_type === 'catchment' && f.geometry.type === 'Polygon') { (byPhase[1] ??= []).push(f); continue; }
    const g = f.geometry;
    if (g.type === 'Point') pts.push(g.coordinates); else if (g.type === 'LineString') pts.push(...g.coordinates); else pts.push(...g.coordinates[0]);
    (byPhase[f.properties.phase_id] ??= []).push(f);
  }
  if (!pts.length) return undefined;
  const lons = pts.map(p => p[0]), lats = pts.map(p => p[1]);
  const lon = (Math.min(...lons) + Math.max(...lons)) / 2, lat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const radius = Math.max(2000, Math.max(Math.max(...lons) - Math.min(...lons), Math.max(...lats) - Math.min(...lats)) * 111_000 / 2);
  return { lon, lat, radius, byPhase };
}

function addFeature(v: Cesium.Viewer, f: AssetFeature, css: string) {
  const color = Cesium.Color.fromCssColorString(css);
  const g = f.geometry;
  if (g.type === 'Point') v.entities.add({ position: Cesium.Cartesian3.fromDegrees(g.coordinates[0], g.coordinates[1]), point: { pixelSize: 7, color, outlineColor: Cesium.Color.WHITE.withAlpha(0.6), outlineWidth: 1 } });
  else if (g.type === 'LineString') v.entities.add({ polyline: { positions: Cesium.Cartesian3.fromDegreesArray(g.coordinates.flat()), width: 3, material: new Cesium.PolylineGlowMaterialProperty({ glowPower: 0.25, color }) } });
  else v.entities.add({ polygon: { hierarchy: Cesium.Cartesian3.fromDegreesArray(g.coordinates[0].flat()), material: color.withAlpha(f.properties.asset_type === 'catchment' ? 0.12 : 0.45), outline: true, outlineColor: color } });
}
