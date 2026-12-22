import { useEffect, useMemo, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { Box, Layers, Map as MapIcon, Maximize2, Pause, Play, ShieldCheck } from 'lucide-react';
import type { AssetFeature, Step } from '../lib/types.ts';
import { PHASE_COLOR, PHASE_NAME, POWER_FLOW, WATER_FLOW, stateStyle } from '../lib/gisStyle.ts';
import { ENTITY, STATUS } from '../lib/palette.ts';
import { activity, formatFlow, linkFlow, type LinkFlow } from '../lib/networkFlows.ts';
import { FlowMaterialProperty, setFlowMotion } from '../lib/cesiumFlow.ts';
import { useOnScreen, useReducedMotion } from '../lib/visibility.ts';
import { AC_LIMITS, acOf } from '../lib/acflow.ts';
import { HYD_LIMITS, hydOf } from '../lib/hydraulics.ts';
import { BAND_COLOR, BAND_WORD, linkMark, overlayFor, type Overlay, type OverlayBand, type OverlayMode } from '../lib/verificationOverlay.ts';
import { istLabel } from '../lib/format.ts';
import { useRegistryGraph, useTerrain } from '../api.ts';
import { syntheticTerrainProvider } from '../lib/terrainProvider.ts';
import { useApp } from '../store.ts';
import { liveValues } from './AssetPanel.tsx';

// Local GeoJSON only: no Cesium ion, terrain or imagery credentials are used (architecture: optional).
const LAYER_OFFSET: Record<string, number> = { catchment: 0, consumer: 5, reservoir: 10, solar: 15 };
const LINK_OFFSET = 35;
const RELIEF_BASE_M = 400; // lower bound of the synthetic terrain elevation range (geography.json)
const PHYSICAL = new Set(['electrical_connects', 'hydraulic_connects', 'mechanical_connects']);
const INK = Cesium.Color.fromCssColorString('#e6edf3');
const LABEL_BG = Cesium.Color.fromCssColorString('#0a1018').withAlpha(0.86);
const ALERT_BG = Cesium.Color.fromCssColorString(STATUS.crit);
const ACCENT = Cesium.Color.fromCssColorString('#38bdf8');
const IDLE_LINK = Cesium.Color.fromCssColorString('#5b6f84').withAlpha(0.55);
/** Facility labels shown when zoomed in (registry names). */
const FACILITY = new Set(['HG001-P2-HPS001', 'HG001-P2-SPP001', 'HG001-P3-SUB001', 'HG001-P4-RPS001', 'HG001-P4-WTP001', 'HG001-P3-GRD001', 'HG001-P4-IND001']);

type View = '2d' | '3d';
interface LayerState { catchments: boolean; water: boolean; power: boolean; labels: boolean }
interface LinkRef { entity: Cesium.Entity; source: string; target: string; type: string; positions: [number, number, number][]; lengthKm: number }
interface Hover { x: number; y: number; title: string; subtitle: string; rows: [string, string][]; note?: string }

/** Interactive GIS of the fictional HG-001 case. Click an asset to select it across all screens. */
export function GisMap({ features, step, selectedId, onSelect, alarms = [], height = 600 }: {
  features: AssetFeature[]; step?: Step; selectedId?: string; onSelect: (id?: string) => void;
  alarms?: { category: string; asset_code: string }[]; height?: number;
}) {
  const container = useRef<HTMLDivElement>(null);
  const viewer = useRef<Cesium.Viewer | null>(null);
  const entities = useRef(new Map<string, { entity: Cesium.Entity; feature: AssetFeature }>());
  const links = useRef<LinkRef[]>([]);
  const graph = useRegistryGraph();
  const [view, setView] = useState<View>('2d');
  const terrain = useTerrain(view === '3d');
  const [exaggeration, setExaggeration] = useState(3);
  const [layers, setLayers] = useState<LayerState>({ catchments: true, water: true, power: true, labels: true });
  const [layersOpen, setLayersOpen] = useState(false);
  const [overlayMode, setOverlayMode] = useState<OverlayMode>('off');
  const available = { ac: !!acOf(step), hydraulic: !!hydOf(step) };
  // Verification overlay for the selected hour; undefined when off or when this run has no such result.
  const overlay = useMemo(() => overlayFor(overlayMode, step), [overlayMode, step]);
  const [hoverAt, setHover] = useState<{ id: string; x: number; y: number }>();
  const { playing, setPlaying } = useApp();
  const latest = useRef({ step, onSelect, features });
  latest.current = { step, onSelect, features };
  const pickedOnMap = useRef(false);

  const byCode = useMemo(() => new Map(features.map(f => [f.properties.asset_code, f])), [features]);
  const codeById = useMemo(() => new Map((graph.data?.assets ?? []).map(a => [a.asset_id, a.asset_code])), [graph.data]);

  // Viewer: dark globe, no imagery, continuous rendering at a capped frame rate for flow animation.
  useEffect(() => {
    const v = new Cesium.Viewer(container.current!, {
      baseLayer: false, baseLayerPicker: false, geocoder: false, timeline: false, animation: false, homeButton: false,
      sceneModePicker: false, navigationHelpButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false,
      sceneMode: Cesium.SceneMode.SCENE2D, mapProjection: new Cesium.WebMercatorProjection(),
      requestRenderMode: false, targetFrameRate: 30,
    });
    v.scene.globe.baseColor = Cesium.Color.fromCssColorString('#0c1520');
    v.scene.globe.showGroundAtmosphere = false;
    v.scene.backgroundColor = Cesium.Color.fromCssColorString('#070b11');
    if (v.scene.skyAtmosphere) v.scene.skyAtmosphere.show = false;
    if (v.scene.skyBox) v.scene.skyBox.show = false;
    if (v.scene.sun) v.scene.sun.show = false;
    if (v.scene.moon) v.scene.moon.show = false;
    (v.cesiumWidget.creditContainer as HTMLElement).style.display = 'none';
    const handler = new Cesium.ScreenSpaceEventHandler(v.scene.canvas);
    handler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      const picked = v.scene.pick(click.position);
      const id = picked?.id instanceof Cesium.Entity ? String(picked.id.id) : undefined;
      if (id?.startsWith('link:')) return; // links are not assets
      pickedOnMap.current = true;
      latest.current.onSelect(id);
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    let frame = 0;
    handler.setInputAction((move: Cesium.ScreenSpaceEventHandler.MotionEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const picked = v.scene.pick(move.endPosition);
        const id = picked?.id instanceof Cesium.Entity ? String(picked.id.id) : undefined;
        v.canvas.style.cursor = id && !id.startsWith('link:') ? 'pointer' : 'default';
        setHover(id ? { id, x: move.endPosition.x, y: move.endPosition.y } : undefined);
      });
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
    viewer.current = v;
    return () => { cancelAnimationFrame(frame); handler.destroy(); v.destroy(); viewer.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Render only while the map is on screen and the tab is visible. With reduced motion the flow pulses stand still and
  // Cesium renders on demand (camera moves, entity changes) instead of 30 frames per second.
  const onScreen = useOnScreen(container);
  const reducedMotion = useReducedMotion();
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    setFlowMotion(!reducedMotion);
    v.scene.requestRenderMode = reducedMotion;
    v.scene.maximumRenderTimeChange = Infinity;
    v.useDefaultRenderLoop = onScreen;
    if (onScreen) v.scene.requestRender();
  }, [onScreen, reducedMotion]);
  // Any prop change (step, selection, layers) may restyle entities: make sure an on-demand scene redraws.
  useEffect(() => { viewer.current?.scene.requestRender(); });

  function describe(id: string, at: { x: number; y: number }): Hover | undefined {
    const s = latest.current.step;
    if (id.startsWith('link:')) {
      const link = links.current.find(l => l.entity.id === id);
      if (!link) return undefined;
      const f = s ? linkFlow(link.source, link.target, link.type, s) : null;
      const medium = link.type === 'hydraulic_connects' ? 'Water' : link.type === 'mechanical_connects' ? 'Shaft' : 'Electrical';
      const source = byCode.get(link.source)?.properties.name ?? link.source;
      const target = byCode.get(link.target)?.properties.name ?? link.target;
      const rows: [string, string][] = f ? [['Flow', `${formatFlow(f)}${Math.abs(f.value) <= 1e-9 ? ' (idle)' : ''}`], ['Direction', f.value < 0 ? 'reversed (target → source)' : 'source → target'], ['Engine field', f.basis]] : [['Flow', 'no engine value mapped']];
      const mark = overlay ? linkMark(overlay, link.source, link.target) : undefined;
      if (mark) rows.push(...mark.rows);
      return { x: at.x, y: at.y, title: `${medium} link`, subtitle: `${source} → ${target}`, rows,
        note: f?.aggregate ? 'Aggregate engine value shown on each parallel link (no per-link split simulated).' : 'Schematic registry connection, not a surveyed route.' };
    }
    const f = latest.current.features.find(x => x.id === id);
    if (!f) return undefined;
    const p = f.properties;
    const mark = overlay?.assets.get(p.asset_code);
    return { x: at.x, y: at.y, title: p.asset_code, subtitle: p.name,
      rows: [['Phase', `P${p.phase_id} ${PHASE_NAME[p.phase_id]}`], ['Type', p.asset_type], ...(s ? liveValues(p.asset_code, s) : []), ...(mark?.rows ?? [])] };
  }

  const relief = (elevation: number, offset: number) => (view === '3d' ? Math.max(0, elevation - RELIEF_BASE_M) * exaggeration : 0) + offset;

  // Build asset and link entities (positions depend on view and relief exaggeration).
  useEffect(() => {
    const v = viewer.current;
    if (!v || !features.length) return;
    v.entities.removeAll();
    entities.current.clear();
    links.current = [];
    const order = [...features].sort((a, b) => (LAYER_OFFSET[a.properties.asset_type] ?? 30) - (LAYER_OFFSET[b.properties.asset_type] ?? 30));
    for (const f of order) {
      const p = f.properties;
      const h = relief(p.elevation_m, LAYER_OFFSET[p.asset_type] ?? 30);
      const g = f.geometry;
      const common = {
        id: f.id, name: `${p.asset_code} · ${p.name}`,
        label: new Cesium.LabelGraphics({ show: false, font: '600 12px Inter, Segoe UI, sans-serif', fillColor: INK, showBackground: true, backgroundColor: LABEL_BG,
          backgroundPadding: new Cesium.Cartesian2(7, 4), pixelOffset: new Cesium.Cartesian2(0, -18), disableDepthTestDistance: Number.POSITIVE_INFINITY }),
      };
      let entity: Cesium.Entity;
      if (g.type === 'Polygon') {
        const ring = g.coordinates[0].flatMap(([lon, lat]) => [lon, lat]);
        entity = v.entities.add({ ...common, position: Cesium.Cartesian3.fromDegrees(...centroid(g.coordinates[0]), h + 30),
          polygon: { hierarchy: Cesium.Cartesian3.fromDegreesArray(ring), height: h, outline: true, outlineWidth: 1 } });
      } else if (g.type === 'LineString') {
        const mid = [0, 1].map(i => g.coordinates.reduce((a, c) => a + c[i], 0) / g.coordinates.length);
        // Pipelines run reservoir to reservoir: penstock upper → lower, return pipeline lower → upper.
        const [from, to] = p.asset_code === 'HG001-P1-PST001' ? ['HG001-P1-RES001', 'HG001-P1-RES002'] : ['HG001-P1-RES002', 'HG001-P1-RES001'];
        const h0 = relief(byCode.get(from)?.properties.elevation_m ?? p.elevation_m, 40);
        const h1 = relief(byCode.get(to)?.properties.elevation_m ?? p.elevation_m, 40);
        const n = g.coordinates.length - 1;
        entity = v.entities.add({ ...common, position: Cesium.Cartesian3.fromDegrees(mid[0], mid[1], (h0 + h1) / 2 + 60),
          polyline: { positions: Cesium.Cartesian3.fromDegreesArrayHeights(g.coordinates.flatMap(([lon, lat], i) => [lon, lat, h0 + (h1 - h0) * (i / n)])), width: 4 } });
      } else {
        entity = v.entities.add({ ...common, position: Cesium.Cartesian3.fromDegrees(g.coordinates[0], g.coordinates[1], h + 20),
          point: { pixelSize: 8, outlineColor: Cesium.Color.fromCssColorString('#0a1018'), outlineWidth: 1.5, disableDepthTestDistance: Number.POSITIVE_INFINITY } });
      }
      entities.current.set(f.id, { entity, feature: f });
    }
    // Registry network: electrical, hydraulic and mechanical connections as schematic links.
    for (const c of graph.data?.connections ?? []) {
      if (!PHYSICAL.has(c.connection_type)) continue;
      const source = codeById.get(c.source_asset_id), target = codeById.get(c.target_asset_id);
      if (!source || !target) continue;
      const a = anchor(byCode.get(source), 'out'), b = anchor(byCode.get(target), 'in');
      if (!a || !b) continue;
      const positions: [number, number, number][] = [[a[0], a[1], relief(a[2], LINK_OFFSET)], [b[0], b[1], relief(b[2], LINK_OFFSET)]];
      const lengthKm = Cesium.Cartesian3.distance(Cesium.Cartesian3.fromDegrees(...positions[0]), Cesium.Cartesian3.fromDegrees(...positions[1])) / 1000;
      const entity = v.entities.add({ id: `link:${source}>${target}:${c.connection_type}`,
        polyline: { positions: Cesium.Cartesian3.fromDegreesArrayHeights(positions.flat()), width: 1.5, material: IDLE_LINK } });
      links.current.push({ entity, source, target, type: c.connection_type, positions, lengthKm });
    }
    fit(v, view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [features, graph.data, view, exaggeration, byCode, codeById]);

  // R1: synthetic terrain surface in 3D, with the same base and exaggeration as the asset relief; flat ellipsoid in 2D.
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    const g = terrain.data;
    v.terrainProvider = view === '3d' && g ? syntheticTerrainProvider(g, RELIEF_BASE_M, exaggeration) : new Cesium.EllipsoidTerrainProvider();
    v.scene.globe.enableLighting = view === '3d' && !!g;
    v.scene.requestRender();
  }, [view, exaggeration, terrain.data]);

  // Scene mode follows the view toggle.
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    setHover(undefined);
    if (view === '3d' && v.scene.mode !== Cesium.SceneMode.SCENE3D) { v.scene.morphTo3D(0); fit(v, '3d'); }
    if (view === '2d' && v.scene.mode !== Cesium.SceneMode.SCENE2D) { v.scene.morphTo2D(0); fit(v, '2d'); }
  }, [view]);

  // Run-state styling and flow animation at the selected step.
  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    for (const [id, { entity, feature }] of entities.current) {
      const p = feature.properties;
      const base = stateStyle(feature, step, alarms);
      const mark = overlay?.assets.get(p.asset_code);
      // Overlay: checked elements take their band colour and result label; everything else recedes.
      const style = !overlay ? base : mark
        ? { ...base, color: BAND_COLOR[mark.band], alpha: Math.max(base.alpha, 0.4),
            // On the map only exceptions are labelled; every checked value is in the list and the tooltip.
            label: base.alert ? base.label : mark.band === 'warning' || mark.band === 'violation' || id === selectedId ? mark.label : undefined }
        : { ...base, color: '#33475c', alpha: Math.min(base.alpha, 0.12), label: base.alert ? base.label : undefined };
      const selected = id === selectedId;
      const isCatchment = p.asset_type === 'catchment';
      entity.show = isCatchment ? layers.catchments : true;
      const color = Cesium.Color.fromCssColorString(style.color);
      if (entity.polygon) {
        entity.polygon.material = new Cesium.ColorMaterialProperty(color.withAlpha(style.alpha));
        entity.polygon.outlineColor = new Cesium.ConstantProperty(selected ? ACCENT : color.withAlpha(Math.min(1, style.alpha + 0.4)));
      }
      if (entity.polyline) {
        const active = (p.asset_code === 'HG001-P1-PST001' && (step?.hydro_flow_m3_s ?? 0) > 0) || (p.asset_code === 'HG001-P4-RPL001' && (step?.pump_flow_m3_s ?? 0) > 0);
        entity.polyline.material = active
          ? new FlowMaterialProperty(color, 0.6 + 1.2 * (style.width - 3) / 6, 10) as unknown as Cesium.MaterialProperty
          : new Cesium.PolylineDashMaterialProperty({ color: color.withAlpha(0.7), dashLength: 12 });
        entity.polyline.width = new Cesium.ConstantProperty(selected ? style.width + 3 : style.width);
      }
      if (entity.point) {
        const facility = FACILITY.has(p.asset_code);
        entity.point.color = new Cesium.ConstantProperty(color);
        entity.point.pixelSize = new Cesium.ConstantProperty(selected ? 14 : style.alert ? 12 : mark ? 11 : facility ? 10 : 7);
        entity.point.outlineColor = new Cesium.ConstantProperty(selected ? ACCENT : Cesium.Color.fromCssColorString('#0a1018'));
        entity.point.outlineWidth = new Cesium.ConstantProperty(selected ? 3 : 1.5);
      }
      const label = entity.label!;
      const facilityLabel = !overlay && FACILITY.has(p.asset_code) && !style.label;
      const violation = mark?.band === 'violation';
      label.text = new Cesium.ConstantProperty(style.label ?? (facilityLabel ? p.name : p.asset_code));
      label.show = new Cesium.ConstantProperty(selected || (layers.labels && (!!style.label || facilityLabel)));
      label.distanceDisplayCondition = new Cesium.ConstantProperty(facilityLabel && !selected ? new Cesium.DistanceDisplayCondition(0, 2_500) : undefined);
      label.fillColor = new Cesium.ConstantProperty(style.alert || violation ? Cesium.Color.WHITE : INK);
      label.backgroundColor = new Cesium.ConstantProperty(style.alert || violation ? ALERT_BG : selected ? Cesium.Color.fromCssColorString('#0c4a6e') : LABEL_BG);
      label.font = new Cesium.ConstantProperty(style.alert ? 'bold 13px Inter, Segoe UI, sans-serif' : facilityLabel ? '11px Inter, Segoe UI, sans-serif' : '600 12px Inter, Segoe UI, sans-serif');
      // Alarm labels sit to the right of the asset, clear of the dense equipment markers they would hide behind.
      label.horizontalOrigin = new Cesium.ConstantProperty(style.alert ? Cesium.HorizontalOrigin.LEFT : Cesium.HorizontalOrigin.CENTER);
      label.pixelOffset = new Cesium.ConstantProperty(style.alert ? new Cesium.Cartesian2(70, 0) : new Cesium.Cartesian2(0, selected ? -34 : -18));
      label.eyeOffset = new Cesium.ConstantProperty(new Cesium.Cartesian3(0, 0, selected ? -50 : 0));
    }
    for (const link of links.current) {
      const flow: LinkFlow | null = step ? linkFlow(link.source, link.target, link.type, step) : null;
      const water = link.type === 'hydraulic_connects';
      link.entity.show = water ? layers.water : layers.power;
      const level = flow ? activity(flow) : 0;
      const polyline = link.entity.polyline!;
      if (overlay) {
        // Verification overlay: checked links are solid in their band colour; others fade to topology.
        const mark = linkMark(overlay, link.source, link.target);
        polyline.positions = new Cesium.ConstantProperty(Cesium.Cartesian3.fromDegreesArrayHeights(link.positions.flat()));
        polyline.material = mark
          ? new Cesium.ColorMaterialProperty(Cesium.Color.fromCssColorString(BAND_COLOR[mark.band]).withAlpha(mark.band === 'none' ? 0.6 : 0.95))
          : new Cesium.PolylineDashMaterialProperty({ color: IDLE_LINK.withAlpha(0.25), dashLength: 10 });
        polyline.width = new Cesium.ConstantProperty(mark ? (mark.band === 'violation' ? 6 : mark.band === 'none' ? 2.5 : 4) : 1);
        continue;
      }
      if (!flow || level === 0) {
        polyline.material = new Cesium.PolylineDashMaterialProperty({ color: IDLE_LINK, dashLength: 10 });
        polyline.width = new Cesium.ConstantProperty(1.5);
        polyline.positions = new Cesium.ConstantProperty(Cesium.Cartesian3.fromDegreesArrayHeights(link.positions.flat()));
        continue;
      }
      const pumping = water && /PMP00\d|RPL001/.test(`${link.source}${link.target}`);
      const color = Cesium.Color.fromCssColorString(pumping ? ENTITY.pump : water ? WATER_FLOW : POWER_FLOW);
      const ordered = flow.value < 0 ? [...link.positions].reverse() : link.positions;
      polyline.positions = new Cesium.ConstantProperty(Cesium.Cartesian3.fromDegreesArrayHeights(ordered.flat()));
      // Aggregate values (one engine number shared by parallel links) are drawn thinner and dimmer than real flows.
      polyline.material = new FlowMaterialProperty(color.withAlpha(flow.aggregate ? 0.55 : 0.95), 0.3 + 1.2 * level, Math.max(2, link.lengthKm * 1.4)) as unknown as Cesium.MaterialProperty;
      polyline.width = new Cesium.ConstantProperty(flow.aggregate ? 1.5 : 1.5 + 3.5 * level);
    }
  }, [step, selectedId, features, alarms, layers, graph.data, view, exaggeration, overlay]);

  // Switching the overlay on zooms to the checked elements, which sit close together at the case-area zoom.
  useEffect(() => {
    const v = viewer.current;
    if (!v || !overlay) return;
    const ids = [...overlay.assets.keys()].map(code => byCode.get(code)?.id).filter((x): x is string => !!x);
    fit(v, view, new Set(ids));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlay?.mode, view]);

  // Fly to an asset selected elsewhere (single-line diagram, tables); map clicks do not move the camera.
  useEffect(() => {
    const v = viewer.current;
    if (!v || !selectedId) return;
    if (pickedOnMap.current) { pickedOnMap.current = false; return; }
    const e = entities.current.get(selectedId)?.entity;
    if (e) void v.flyTo(e, { duration: 1.2, offset: new Cesium.HeadingPitchRange(0, view === '3d' ? Cesium.Math.toRadians(-40) : Cesium.Math.toRadians(-90), 9000) });
  }, [selectedId, view]);

  // Tooltip content is derived on every render so it always reflects the current run and hour.
  const hover = hoverAt ? describe(hoverAt.id, hoverAt) : undefined;
  const time = step ? istLabel(step.timestamp_utc) : undefined;
  const tool = 'grid h-8 w-8 place-items-center rounded-md border border-line-strong bg-panel/90 text-ink-2 backdrop-blur hover:border-accent hover:text-ink';
  return (
    <div className="relative h-full overflow-hidden rounded-lg border border-line bg-panel" style={{ minHeight: height }} onMouseLeave={() => setHover(undefined)}>
      <div ref={container} className="absolute inset-0" />
      {/* Playback and time overlay */}
      <div className="absolute left-3 top-3 flex items-center gap-2 rounded-md border border-line-strong bg-panel/90 px-2.5 py-1.5 backdrop-blur">
        <button aria-label={playing ? 'Pause map playback' : 'Play map playback'} onClick={() => setPlaying(!playing)} className="grid h-6 w-6 place-items-center rounded-full bg-accent-strong text-white">
          {playing ? <Pause size={11} /> : <Play size={11} className="ml-0.5" />}
        </button>
        <div className="leading-tight">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">{playing ? 'Playing' : 'Simulated state'}</div>
          <div className="text-xs font-medium tabular-nums text-ink">{time ?? 'no run selected'}</div>
        </div>
      </div>
      {overlay && (
        <div className="absolute left-3 top-[58px] flex max-w-[420px] items-start gap-2 rounded-md border border-line-strong bg-panel/90 px-2.5 py-1.5 text-[11px] backdrop-blur" data-overlay={overlay.mode}>
          <ShieldCheck size={14} className="mt-0.5 shrink-0 text-accent" />
          <div className="leading-tight">
            <div className="font-semibold text-ink">{overlay.mode === 'ac' ? 'AC load-flow verification' : 'Hydraulic network verification'}</div>
            <div className="text-ink-3">{overlay.note}. Read-only check of the committed dispatch; it changes nothing.</div>
          </div>
        </div>
      )}
      {/* Camera and layer controls */}
      <div className="absolute right-3 top-3 flex flex-col items-end gap-1.5">
        <div className="flex gap-1.5">
          <button className={`${tool} ${view === '2d' ? 'border-accent text-ink' : ''}`} onClick={() => setView('2d')} aria-label="2D map" title="2D map"><MapIcon size={15} /></button>
          <button className={`${tool} ${view === '3d' ? 'border-accent text-ink' : ''}`} onClick={() => setView('3d')} aria-label="3D relief" title="3D relief (registry elevations, exaggerated)"><Box size={15} /></button>
          <button className={tool} onClick={() => viewer.current && fit(viewer.current, view)} aria-label="Fit to case area" title="Fit to case area"><Maximize2 size={15} /></button>
          <button className={`${tool} ${layersOpen ? 'border-accent text-ink' : ''}`} onClick={() => setLayersOpen(!layersOpen)} aria-label="Layers" title="Layers"><Layers size={15} /></button>
        </div>
        {layersOpen && (
          <div className="w-60 rounded-md border border-line-strong bg-panel/95 p-2.5 text-xs text-ink-2 backdrop-blur">
            {([['catchments', 'Catchments'], ['water', 'Water network'], ['power', 'Electrical network'], ['labels', 'State labels']] as [keyof LayerState, string][]).map(([k, label]) => (
              <label key={k} className="flex cursor-pointer items-center gap-2 py-0.5">
                <input type="checkbox" checked={layers[k]} onChange={e => setLayers({ ...layers, [k]: e.target.checked })} />{label}
              </label>
            ))}
            <fieldset className="mt-2 border-t border-line pt-2">
              <legend className="mb-0.5 font-semibold text-ink-3">Verification overlay</legend>
              {([['off', 'Off', true, ''], ['ac', 'AC loading + voltage', available.ac, 'Run has no AC verification (re-run from P3)'],
                ['hydraulic', 'Hydraulic pressure + lift', available.hydraulic, 'Run has no hydraulic verification (re-run from P4)']] as [OverlayMode, string, boolean, string][]).map(([k, label, ok, why]) => (
                <label key={k} className={`flex items-center gap-2 py-0.5 ${ok ? 'cursor-pointer' : 'cursor-not-allowed text-ink-3'}`} title={ok ? undefined : why}>
                  <input type="radio" name="verification-overlay" value={k} checked={overlayMode === k} disabled={!ok} onChange={() => setOverlayMode(k)} />{label}
                </label>
              ))}
              {overlayMode !== 'off' && !overlay && <div className="mt-1 text-[10px] text-warn">No {overlayMode === 'ac' ? 'AC' : 'hydraulic'} result for this run; showing flows.</div>}
            </fieldset>
            {view === '3d' && (
              <label className="mt-2 block border-t border-line pt-2">Vertical exaggeration {exaggeration}×
                <input type="range" min={1} max={8} step={1} value={exaggeration} onChange={e => setExaggeration(Number(e.target.value))} className="w-full" />
              </label>
            )}
          </div>
        )}
      </div>
      {hover && (
        <div className="pointer-events-none absolute z-10 max-w-xs rounded-md border border-line-strong bg-[#0a1018]/95 px-3 py-2 text-xs shadow-xl"
          style={{ left: Math.min(hover.x + 14, (container.current?.clientWidth ?? 600) - 300), top: hover.y + 14 }}>
          <div className="font-mono text-[11px] text-accent">{hover.title}</div>
          <div className="mb-1 font-medium text-ink">{hover.subtitle}</div>
          {hover.rows.map(([k, val]) => <div key={k} className="flex justify-between gap-4"><span className="text-ink-3">{k}</span><span className="text-right tabular-nums text-ink">{val}</span></div>)}
          {hover.note && <div className="mt-1 text-[10px] text-ink-3">{hover.note}</div>}
        </div>
      )}
      {overlay && <OverlayList overlay={overlay} selectedCode={features.find(f => f.id === selectedId)?.properties.asset_code}
        onPick={code => { const id = byCode.get(code)?.id; if (id) onSelect(id); }} />}
      <Legend view={view} overlay={overlay} terrainShown={!!terrain.data} />
    </div>
  );
}

const SEVERITY: Record<OverlayBand, number> = { violation: 0, warning: 1, ok: 2, none: 3 };
const BAND_ICON: Record<OverlayBand, string> = { violation: '✕', warning: '!', ok: '✓', none: '–' };

/** Every checked element at this hour, worst first; a row selects the asset (and the map flies to it). */
function OverlayList({ overlay, selectedCode, onPick }: { overlay: Overlay; selectedCode?: string; onPick: (code: string) => void }) {
  const rows = [...overlay.assets.entries()].sort(([a, x], [b, y]) => SEVERITY[x.band] - SEVERITY[y.band] || a.localeCompare(b));
  const count = (b: OverlayBand) => rows.filter(([, m]) => m.band === b).length;
  return (
    <div className="absolute bottom-3 right-3 w-72 rounded-md border border-line-strong bg-panel/95 text-[11px] backdrop-blur" data-overlay-list>
      <div className="flex items-center justify-between border-b border-line px-2.5 py-1.5">
        <span className="font-semibold text-ink">Checked at this hour</span>
        <span className="tabular-nums text-ink-3">{rows.length} · <span className="text-crit">{count('violation')} viol.</span> · <span className="text-warn">{count('warning')} warn.</span></span>
      </div>
      <ul className="max-h-48 overflow-y-auto py-1">
        {rows.map(([code, m]) => (
          <li key={code}>
            <button type="button" onClick={() => onPick(code)}
              className={`flex w-full items-center gap-2 px-2.5 py-0.5 text-left hover:bg-panel-3 ${code === selectedCode ? 'bg-sky-500/10' : ''}`}>
              <span className="grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full text-[9px] font-bold text-[#0a1018]" style={{ background: BAND_COLOR[m.band] }} aria-label={BAND_WORD[m.band]}>{BAND_ICON[m.band]}</span>
              <span className="truncate tabular-nums text-ink-2">{m.label}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Legend({ view, overlay, terrainShown }: { view: View; overlay?: Overlay; terrainShown: boolean }) {
  const [open, setOpen] = useState(true);
  const line = (color: string, dashed = false) => <i className="inline-block h-0 w-5 border-t-2" style={{ borderColor: color, borderStyle: dashed ? 'dashed' : 'solid' }} />;
  return (
    <div className="absolute bottom-3 left-3 max-w-[480px] rounded-md border border-line-strong bg-panel/90 px-3 py-2 text-[11px] text-ink-2 backdrop-blur">
      <button className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-ink-3 hover:text-ink" onClick={() => setOpen(!open)}>Legend {open ? '−' : '+'}</button>
      {open && (
        <>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {Object.entries(PHASE_NAME).map(([p, name]) => (
              <span key={p} className="inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full" style={{ background: PHASE_COLOR[Number(p)] }} />P{p} {name}</span>
            ))}
          </div>
          {overlay ? (
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1" data-overlay-legend>
              {(['ok', 'warning', 'violation', 'none'] as OverlayBand[]).map(b => <span key={b} className="inline-flex items-center gap-1">{line(BAND_COLOR[b])}{BAND_WORD[b]}</span>)}
              <span className="w-full text-ink-3">{overlay.mode === 'ac'
                ? `Lines and transformers by AC loading (warning ≥ ${Math.round(AC_LIMITS.loadingWarning * 100)} %, limit ${Math.round(AC_LIMITS.loadingLimit * 100)} %); buses by voltage (${AC_LIMITS.voltageMinPu}–${AC_LIMITS.voltageMaxPu} pu). Feeders and P4 loads are not in the AC model.`
                : `Service zones by pressure (${HYD_LIMITS.pressureMinM}–${HYD_LIMITS.pressureMaxM} m); pumped mains by velocity (warning > ${HYD_LIMITS.velocityWarningMs} m/s), labelled with the lift and power needed.`}</span>
            </div>
          ) : (
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1">{line(WATER_FLOW)}water flow</span>
            <span className="inline-flex items-center gap-1">{line(ENTITY.pump)}return pumping</span>
            <span className="inline-flex items-center gap-1">{line(POWER_FLOW)}power flow</span>
            <span className="inline-flex items-center gap-1">{line('#5b6f84', true)}idle / topology only</span>
            <span className="inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full" style={{ background: STATUS.crit }} />alarm / fault</span>
          </div>
          )}
          <div className="mt-1 text-ink-3">
            Fictional synthetic geography (EPSG:4326 display of EPSG:32643 data); no basemap. Links are schematic registry connections; animation speed follows engine flow.
            {view === '3d' && (terrainShown ? ' 3D relief: synthetic procedural terrain and registry elevations (synthetic datum), both exaggerated; not surveyed.' : ' 3D relief places assets at registry elevations (synthetic datum), exaggerated; terrain surface unavailable.')}
          </div>
        </>
      )}
    </div>
  );
}

/** Fit the camera to all non-catchment assets (catchments extend far beyond the engineering area). */
function fit(v: Cesium.Viewer, view: View, only?: Set<string>) {
  const now = Cesium.JulianDate.now();
  const points = v.entities.values
    .filter(e => only ? only.has(String(e.id))
      : !String(e.id).startsWith('link:') && !String(e.name ?? '').includes('Subcatchment') && !String(e.name ?? '').includes('land catchment'))
    .map(e => e.position?.getValue(now))
    .filter((p): p is Cesium.Cartesian3 => !!p);
  if (!points.length) return;
  if (view === '2d') {
    const carto = points.map(p => Cesium.Cartographic.fromCartesian(p));
    const r = Cesium.Rectangle.fromCartographicArray(carto);
    const padW = r.width * 0.1, padH = r.height * 0.16;
    v.camera.setView({ destination: new Cesium.Rectangle(r.west - padW, r.south - padH * 1.6, r.east + padW, r.north + padH * 1.4) });
    return;
  }
  const sphere = Cesium.BoundingSphere.fromPoints(points);
  v.camera.flyToBoundingSphere(sphere, { duration: 0, offset: new Cesium.HeadingPitchRange(Cesium.Math.toRadians(20), Cesium.Math.toRadians(-32), sphere.radius * 2.4) });
}

/** Link endpoint for an asset: point, polygon centroid, or pipeline start ('in') / end ('out'). */
function anchor(f: AssetFeature | undefined, side: 'in' | 'out'): [number, number, number] | undefined {
  if (!f) return undefined;
  const g = f.geometry;
  const z = f.properties.elevation_m;
  if (g.type === 'Point') return [g.coordinates[0], g.coordinates[1], z];
  if (g.type === 'Polygon') return [...centroid(g.coordinates[0]), z];
  const c = side === 'in' ? g.coordinates[0] : g.coordinates[g.coordinates.length - 1];
  return [c[0], c[1], z];
}

function centroid(ring: number[][]): [number, number] {
  const points = ring.slice(0, -1);
  return [points.reduce((a, p) => a + p[0], 0) / points.length, points.reduce((a, p) => a + p[1], 0) / points.length];
}
