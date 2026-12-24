// Illustrative landscape dressing for the site block: Indian tree species, shrubs, crop fields and boulders.
// Everything here is decorative (deterministic scatter), not land-cover or survey data.
import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { AssetFeature } from '../lib/types.ts';
import { pointInRing, rng, surfaceAt, toXZ, toY, type Ring, type SiteFrame, type TerrainSample } from '../lib/siteModel.ts';

interface FloraProps {
  frame: SiteFrame; sample: TerrainSample; features: AssetFeature[];
  reservoirs: { ring: Ring }[]; particles: number; S?: number;
}

type Species = 'mango' | 'banyan' | 'neem' | 'teak' | 'palm';
interface Plant { x: number; y: number; z: number; s: number; rot: number; tilt: number; species: Species; tone: number }
interface Item { x: number; y: number; z: number; sx: number; sy: number; sz: number; rot: number; color: THREE.Color }

/** Crown colours: mango/banyan deep glossy green, neem bright mid-green, teak olive, palm yellow-green. */
const CROWN: Record<Species, string> = { mango: '#2f6a2a', banyan: '#2a5e26', neem: '#5c9a36', teak: '#6a8a2e', palm: '#7aa83c' };
const TRUNK = '#5a4130', PALM_TRUNK = '#8a6f50';
const FIELD = ['#8fbf4a', '#a6c94e', '#d2b84a', '#7aa93f', '#a8875a', '#c4d36a'];

export function SiteFlora({ frame, sample, features, reservoirs, particles, S = 1 }: FloraProps) {
  const span = Math.max(frame.width, frame.depth);
  const unit = Math.sqrt(S);
  const data = useMemo(() => {
    const r = rng(1729);
    const zones = features.filter(f => f.properties.asset_type === 'consumer' && f.geometry.type === 'Polygon').map(f => (f.geometry as { coordinates: number[][][] }).coordinates[0] as Ring);
    // Keep equipment readable: no plants within a clearance radius of any asset point or line vertex.
    const keep: [number, number][] = [];
    for (const f of features) {
      if (f.properties.asset_type === 'catchment' || f.properties.asset_type === 'reservoir') continue;
      const g = f.geometry;
      const pts = g.type === 'Point' ? [g.coordinates] : g.type === 'LineString' ? g.coordinates : g.type === 'Polygon' ? g.coordinates[0] : [];
      for (const c of pts as number[][]) keep.push(toXZ(frame, c[0], c[1]));
    }
    const clear = span * 0.018, clear2 = clear * clear;
    const nearAsset = (x: number, z: number) => keep.some(([a, b]) => (a - x) ** 2 + (b - z) ** 2 < clear2);
    const inWater = (lon: number, lat: number) => reservoirs.some(x => pointInRing(lon, lat, x.ring));
    const dLon = (frame.east - frame.west) / 400, dLat = (frame.north - frame.south) / 400;
    const probe = (lon: number, lat: number) => {
      const zM = surfaceAt(frame, sample, lon, lat);
      const y = toY(frame, zM);
      const gx = toY(frame, surfaceAt(frame, sample, lon + dLon, lat)) - y, gz = toY(frame, surfaceAt(frame, sample, lon, lat + dLat)) - y;
      const step = frame.width / 400;
      const slope = Math.hypot(gx, gz) / step;
      const t = (zM - sample.minM) / Math.max(1, sample.maxM - sample.minM);
      // Distance (in probes) to the nearest water, for palms along the shore.
      let shore = false;
      for (const [ax, ay] of [[6, 0], [-6, 0], [0, 6], [0, -6]]) if (inWater(lon + ax * dLon * 4, lat + ay * dLat * 4)) { shore = true; break; }
      return { y, slope, t, shore };
    };
    const rand = () => [frame.west + (frame.east - frame.west) * r(), frame.south + (frame.north - frame.south) * r()] as const;

    // Trees: denser in the valley and on gentle slopes, thinner on the plateau and on steep scarps.
    const plants: Plant[] = [];
    const nTrees = Math.round(2600 * particles);
    for (let tries = 0; plants.length < nTrees && tries < nTrees * 8; tries++) {
      const [lon, lat] = rand();
      if (inWater(lon, lat) || zones.some(z => pointInRing(lon, lat, z))) continue;
      const [x, z] = toXZ(frame, lon, lat);
      if (nearAsset(x, z)) continue;
      const p = probe(lon, lat);
      const keepP = (p.slope > 1.1 ? 0.25 : 1) * (p.t > 0.8 ? 0.45 : 1) * (0.55 + 0.45 * (1 - p.t));
      if (r() > keepP) continue;
      const k = r();
      const species: Species = p.shore && k < 0.45 ? 'palm'
        : p.t < 0.45 ? (k < 0.3 ? 'mango' : k < 0.42 ? 'banyan' : k < 0.75 ? 'neem' : k < 0.88 ? 'teak' : 'palm')
        : (k < 0.4 ? 'teak' : k < 0.72 ? 'neem' : k < 0.95 ? 'mango' : 'banyan');
      const base = species === 'banyan' ? 0.42 : species === 'palm' ? 0.3 : 0.26;
      plants.push({ x, y: p.y, z, s: (base + r() * 0.18) * unit, rot: r() * Math.PI * 2, tilt: (r() - 0.5) * 0.25, species, tone: r() });
    }

    // Shrubs and grass tufts: low, yellow-green, everywhere on land.
    const shrubs: Item[] = [];
    const nShrubs = Math.round(1800 * particles);
    const shrubBase = new THREE.Color('#7f9b3c');
    for (let tries = 0; shrubs.length < nShrubs && tries < nShrubs * 5; tries++) {
      const [lon, lat] = rand();
      if (inWater(lon, lat)) continue;
      const [x, z] = toXZ(frame, lon, lat);
      if (nearAsset(x, z)) continue;
      const p = probe(lon, lat);
      const s = (0.07 + r() * 0.09) * unit;
      shrubs.push({ x, y: p.y + s * 0.4, z, sx: s * (1 + r() * 0.6), sy: s * 0.7, sz: s, rot: r() * 6.28, color: shrubBase.clone().offsetHSL((r() - 0.5) * 0.06, (r() - 0.5) * 0.1, (r() - 0.5) * 0.12) });
    }

    // Boulders on steep ground and the plateau edge.
    const rocks: Item[] = [];
    const nRocks = Math.round(320 * particles);
    const rockBase = new THREE.Color('#8b8177');
    for (let tries = 0; rocks.length < nRocks && tries < nRocks * 30; tries++) {
      const [lon, lat] = rand();
      if (inWater(lon, lat)) continue;
      const [x, z] = toXZ(frame, lon, lat);
      if (nearAsset(x, z)) continue;
      const p = probe(lon, lat);
      if (p.slope < 0.7 && r() > 0.08) continue;
      const s = (0.06 + r() * 0.12) * unit;
      rocks.push({ x, y: p.y + s * 0.2, z, sx: s * (1 + r() * 0.7), sy: s * (0.5 + r() * 0.4), sz: s, rot: r() * 6.28, color: rockBase.clone().offsetHSL(0, 0, (r() - 0.5) * 0.14) });
    }

    // Crop fields: rectangular plot clusters on flat, low ground (kharif greens, mustard, fallow).
    const fields: Item[] = [];
    const nClusters = Math.round(26 * particles);
    const plot = 0.55 * unit;
    for (let c = 0, tries = 0; c < nClusters && tries < nClusters * 40; tries++) {
      const [lon, lat] = rand();
      const p = probe(lon, lat);
      if (p.t > 0.35 || p.slope > 0.35 || inWater(lon, lat) || zones.some(z => pointInRing(lon, lat, z))) continue;
      const [cx, cz] = toXZ(frame, lon, lat);
      if (nearAsset(cx, cz)) continue;
      c++;
      const rot = r() * Math.PI, cols = 2 + Math.floor(r() * 3), rows = 2 + Math.floor(r() * 3);
      const cos = Math.cos(rot), sin = Math.sin(rot);
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
        const w = plot * (0.8 + r() * 0.5), d = plot * (0.6 + r() * 0.4);
        const lx = (i - (cols - 1) / 2) * plot * 1.08, lz = (j - (rows - 1) / 2) * plot * 0.85;
        const x = cx + lx * cos - lz * sin, z = cz + lx * sin + lz * cos;
        if (nearAsset(x, z)) continue;
        const plon = frame.lon0 + x / frame.kx, plat = frame.lat0 - z / frame.ky;
        if (inWater(plon, plat)) continue;
        const y = toY(frame, surfaceAt(frame, sample, plon, plat));
        fields.push({ x, y: y + 0.015 * unit, z, sx: w, sy: 0.01 * unit, sz: d, rot: -rot, color: new THREE.Color(FIELD[Math.floor(r() * FIELD.length)]).offsetHSL(0, 0, (r() - 0.5) * 0.06) });
      }
    }
    return { plants, shrubs, rocks, fields };
  }, [frame, sample, features, reservoirs, particles, span, unit]);

  const by = (sp: Species[]) => data.plants.filter(p => sp.includes(p.species));
  const broad = useMemo(() => by(['mango', 'banyan', 'neem']), [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const teak = useMemo(() => by(['teak']), [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const palms = useMemo(() => by(['palm']), [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const hardwood = useMemo(() => [...broad, ...teak], [broad, teak]);
  return (
    <group>
      {/* Hardwood trunks (mango, banyan, neem, teak). */}
      <Instanced items={hardwood} color={TRUNK} geometry={TRUNK_GEO} place={(o, p) => { const h = p.species === 'teak' ? 2.2 : 1.3; o.position.set(p.x, p.y + p.s * h * 0.5, p.z); o.scale.set(p.s * (p.species === 'banyan' ? 1.6 : 1), p.s * h, p.s * (p.species === 'banyan' ? 1.6 : 1)); }} />
      {/* Broad rounded crowns: mango and banyan dark and wide, neem lighter. */}
      <Instanced items={broad} geometry={CROWN_GEO} shadow tint={p => CROWN[p.species]} place={(o, p) => { const w = p.species === 'banyan' ? 2.3 : p.species === 'mango' ? 1.7 : 1.4; o.position.set(p.x, p.y + p.s * (1.3 + w * 0.42), p.z); o.rotation.set(0, p.rot, 0); o.scale.set(p.s * w, p.s * w * 0.72, p.s * w * (0.9 + p.tone * 0.2)); }} />
      {/* Teak / sal: tall oval crowns. */}
      <Instanced items={teak} geometry={CROWN_GEO} shadow tint={p => CROWN[p.species]} place={(o, p) => { o.position.set(p.x, p.y + p.s * 2.9, p.z); o.rotation.set(0, p.rot, 0); o.scale.set(p.s * 0.95, p.s * 1.5, p.s * 0.95); }} />
      {/* Coconut palms: slender leaning trunks with a fan of fronds. */}
      <Instanced items={palms} color={PALM_TRUNK} geometry={PALM_TRUNK_GEO} place={(o, p) => { o.position.set(p.x, p.y + p.s * 1.9, p.z); o.rotation.set(p.tilt, p.rot, p.tilt * 0.6); o.scale.set(p.s, p.s * 3.8, p.s); }} />
      <Instanced items={palms} geometry={FROND_GEO} shadow tint={p => CROWN[p.species]} place={(o, p) => { o.position.set(p.x + Math.sin(p.tilt) * p.s * 1.6, p.y + p.s * 3.75, p.z); o.rotation.set(0, p.rot, 0); o.scale.set(p.s * 1.9, p.s * 0.75, p.s * 1.9); }} />
      <Instanced items={data.shrubs} geometry={SHRUB_GEO} itemColor place={itemPlace} />
      <Instanced items={data.rocks} geometry={ROCK_GEO} itemColor shadow place={itemPlace} />
      <Instanced items={data.fields} geometry={FIELD_GEO} itemColor receive place={itemPlace} />
    </group>
  );
}

const itemPlace = (o: THREE.Object3D, it: Item) => { o.position.set(it.x, it.y, it.z); o.rotation.set(0, it.rot, 0); o.scale.set(it.sx, it.sy, it.sz); };
const TRUNK_GEO = new THREE.CylinderGeometry(0.09, 0.14, 1, 6);
const CROWN_GEO = new THREE.IcosahedronGeometry(1, 1);
const PALM_TRUNK_GEO = new THREE.CylinderGeometry(0.05, 0.08, 1, 5);
/** Drooping frond fan: an open, inverted low cone with few segments reads as radiating leaves. */
const FROND_GEO = (() => { const g = new THREE.ConeGeometry(1, 0.6, 7, 1, true); g.rotateX(Math.PI); return g; })();
const SHRUB_GEO = new THREE.IcosahedronGeometry(1, 0);
const ROCK_GEO = new THREE.DodecahedronGeometry(1, 0);
const FIELD_GEO = new THREE.BoxGeometry(1, 1, 1);

function Instanced<T>({ items, geometry, color, tint, itemColor, place, shadow, receive }: {
  items: T[]; geometry: THREE.BufferGeometry; color?: string; tint?: (t: T) => string; itemColor?: boolean;
  place: (o: THREE.Object3D, t: T) => void; shadow?: boolean; receive?: boolean;
}) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = mesh.current; if (!m) return;
    const o = new THREE.Object3D(), c = new THREE.Color(), r = rng(items.length + 11);
    items.forEach((it, i) => {
      o.rotation.set(0, 0, 0); place(o, it); o.updateMatrix(); m.setMatrixAt(i, o.matrix);
      if (itemColor) m.setColorAt(i, (it as unknown as Item).color);
      else if (tint) { c.set(tint(it)).offsetHSL((r() - 0.5) * 0.04, (r() - 0.5) * 0.08, (r() - 0.5) * 0.1); m.setColorAt(i, c); }
    });
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.computeBoundingSphere();
  }, [items, place, itemColor, tint]);
  if (!items.length) return null;
  return (
    <instancedMesh key={items.length} ref={mesh} args={[geometry, undefined, items.length]} castShadow={shadow} receiveShadow={receive}>
      <meshStandardMaterial color={color ?? '#ffffff'} roughness={0.85} flatShading={!receive} side={geometry === FROND_GEO ? THREE.DoubleSide : THREE.FrontSide} />
    </instancedMesh>
  );
}
