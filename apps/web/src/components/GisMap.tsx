import { useEffect, useRef } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import type { AssetFeature, Step } from '../lib/types.ts';
import { PHASE_NAME, stateStyle } from '../lib/gisStyle.ts';
import { PHASE_COLOR } from '../lib/palette.ts';

// Local GeoJSON only: no Cesium ion, terrain or imagery credentials are used (architecture: optional).
const HEIGHT: Record<string, number> = { catchment: 0, consumer: 5, reservoir: 10, solar: 15 };

/** Interactive GIS of the fictional HG-001 case. Click an asset to select it across all screens. */
export function GisMap({ features, step, selectedId, onSelect, alarms = [], height = 560 }: {
  features: AssetFeature[]; step?: Step; selectedId?: string; onSelect: (id?: string) => void;
  alarms?: { category: string; asset_code: string }[]; height?: number;
}) {
  const container = useRef<HTMLDivElement>(null);
  const viewer = useRef<Cesium.Viewer | null>(null);
  const entities = useRef(new Map<string, { entity: Cesium.Entity; feature: AssetFeature }>());
  const select = useRef(onSelect);
  select.current = onSelect;

  useEffect(() => {
    const v = new Cesium.Viewer(container.current!, {
      baseLayer: false, baseLayerPicker: false, geocoder: false, timeline: false, animation: false, homeButton: false,
      sceneModePicker: true, navigationHelpButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false,
      requestRenderMode: true,
    });
    v.scene.globe.baseColor = Cesium.Color.fromCssColorString('#0e1822');
    v.scene.globe.showGroundAtmosphere = false;
    if (v.scene.skyAtmosphere) v.scene.skyAtmosphere.show = false;
    (v.cesiumWidget.creditContainer as HTMLElement).style.display = 'none';
    const handler = new Cesium.ScreenSpaceEventHandler(v.scene.canvas);
    handler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      const picked = v.scene.pick(click.position);
      select.current(picked?.id instanceof Cesium.Entity ? picked.id.id : undefined);
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    viewer.current = v;
    return () => { handler.destroy(); v.destroy(); viewer.current = null; };
  }, []);

  useEffect(() => {
    const v = viewer.current;
    if (!v || !features.length) return;
    v.entities.removeAll();
    entities.current.clear();
    // Draw large areas first so equipment stays on top.
    const order = [...features].sort((a, b) => (HEIGHT[a.properties.asset_type] ?? 30) - (HEIGHT[b.properties.asset_type] ?? 30));
    for (const f of order) {
      const h = HEIGHT[f.properties.asset_type] ?? 30;
      const g = f.geometry;
      const common = { id: f.id, name: `${f.properties.asset_code} · ${f.properties.name}`,
        label: new Cesium.LabelGraphics({ show: false, font: '12px sans-serif', fillColor: Cesium.Color.fromCssColorString('#0f172a'),
          showBackground: true, backgroundColor: Cesium.Color.WHITE.withAlpha(0.85), pixelOffset: new Cesium.Cartesian2(0, -18),
          disableDepthTestDistance: Number.POSITIVE_INFINITY }) };
      let entity: Cesium.Entity;
      if (g.type === 'Polygon') {
        const ring = g.coordinates[0].flatMap(([lon, lat]) => [lon, lat]);
        entity = v.entities.add({ ...common, position: Cesium.Cartesian3.fromDegrees(...centroid(g.coordinates[0]), h + 30),
          polygon: { hierarchy: Cesium.Cartesian3.fromDegreesArray(ring), height: h, outline: true } });
      } else if (g.type === 'LineString') {
        // Label at the mean vertex so it sits mid-route, away from the endpoint reservoir labels.
        const mid = [0, 1].map(i => g.coordinates.reduce((a, c) => a + c[i], 0) / g.coordinates.length);
        entity = v.entities.add({ ...common, position: Cesium.Cartesian3.fromDegrees(mid[0], mid[1], 60),
          polyline: { positions: Cesium.Cartesian3.fromDegreesArrayHeights(g.coordinates.flatMap(([lon, lat]) => [lon, lat, 40])) } });
      } else {
        entity = v.entities.add({ ...common, position: Cesium.Cartesian3.fromDegrees(g.coordinates[0], g.coordinates[1], 50),
          point: { pixelSize: 8, outlineColor: Cesium.Color.WHITE, outlineWidth: 1.5, disableDepthTestDistance: Number.POSITIVE_INFINITY } });
      }
      entities.current.set(f.id, { entity, feature: f });
    }
    const focus = [...entities.current.values()].filter(e => e.feature.properties.asset_type !== 'catchment').map(e => e.entity);
    void v.zoomTo(focus.length ? focus : v.entities);
  }, [features]);

  useEffect(() => {
    const v = viewer.current;
    if (!v) return;
    for (const [id, { entity, feature }] of entities.current) {
      const style = stateStyle(feature, step, alarms);
      const selected = id === selectedId;
      const color = Cesium.Color.fromCssColorString(selected ? '#0f172a' : style.color);
      if (entity.polygon) {
        entity.polygon.material = new Cesium.ColorMaterialProperty(Cesium.Color.fromCssColorString(style.color).withAlpha(style.alpha));
        entity.polygon.outlineColor = new Cesium.ConstantProperty(color);
      }
      if (entity.polyline) {
        entity.polyline.material = new Cesium.ColorMaterialProperty(color);
        entity.polyline.width = new Cesium.ConstantProperty(selected ? style.width + 2 : style.width);
      }
      if (entity.point) {
        entity.point.color = new Cesium.ConstantProperty(color);
        entity.point.pixelSize = new Cesium.ConstantProperty(selected ? 13 : style.alert ? 11 : 8);
      }
      entity.label!.text = new Cesium.ConstantProperty(style.label ?? feature.properties.asset_code);
      entity.label!.show = new Cesium.ConstantProperty(selected || !!style.label);
      // Alarms must read at a glance: white on red, bold, lifted above and drawn in front of nearby markers.
      entity.label!.fillColor = new Cesium.ConstantProperty(style.alert ? Cesium.Color.WHITE : Cesium.Color.fromCssColorString('#0f172a'));
      entity.label!.backgroundColor = new Cesium.ConstantProperty(style.alert ? Cesium.Color.fromCssColorString('#dc2626') : Cesium.Color.WHITE.withAlpha(0.85));
      entity.label!.font = new Cesium.ConstantProperty(style.alert ? 'bold 13px sans-serif' : '12px sans-serif');
      // Alarm labels sit to the right of the asset, clear of the dense equipment markers they would hide behind.
      entity.label!.horizontalOrigin = new Cesium.ConstantProperty(style.alert ? Cesium.HorizontalOrigin.LEFT : Cesium.HorizontalOrigin.CENTER);
      entity.label!.pixelOffset = new Cesium.ConstantProperty(style.alert ? new Cesium.Cartesian2(70, 0) : new Cesium.Cartesian2(0, -18));
    }
    v.scene.requestRender();
  }, [step, selectedId, features, alarms]);

  return (
    <div className="relative overflow-hidden rounded-lg border border-line bg-panel">
      <div ref={container} style={{ height }} />
      <div className="absolute bottom-2 left-2 rounded-md border border-line bg-panel/90 px-2 py-1 text-xs text-ink-2 backdrop-blur">
        {Object.entries(PHASE_NAME).map(([p, name]) => (
          <span key={p} className="mr-2 inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full" style={{ background: PHASE_COLOR[Number(p)] }} />P{p} {name}</span>
        ))}
        <div className="text-ink-3">Fictional synthetic geography (EPSG:4326 display of EPSG:32643 data); no basemap or terrain.</div>
      </div>
    </div>
  );
}

function centroid(ring: number[][]): [number, number] {
  const points = ring.slice(0, -1);
  return [points.reduce((a, p) => a + p[0], 0) / points.length, points.reduce((a, p) => a + p[1], 0) / points.length];
}
