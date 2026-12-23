import type { AssetFeature, Step } from './types.ts';
import { sampleHeight, type TerrainGrid } from './terrain.ts';

/**
 * U3 site-block model (pure, testable). Builds a local metric frame around the version's engineering area, samples the
 * version DEM onto a block mesh and places every registry asset by its own geometry. Nothing here is HG-001 specific:
 * extents, assets and heights come from the active version's registry and DEM.
 *
 * Model space: x = east, z = south (three.js right-handed, y up), 1 unit = UNIT metres horizontally; heights are
 * (z_m - base) * exaggeration / UNIT.
 */
export const UNIT = 100;
export const SEGMENTS = 120;

export interface SiteFrame {
  lon0: number; lat0: number; kx: number; ky: number;
  west: number; east: number; south: number; north: number;
  width: number; depth: number; base: number; exaggeration: number; slabDepth: number;
}

export type Ring = [number, number][];

const EARTH = 111_320;
export function frameFor(features: AssetFeature[], grid: TerrainGrid | undefined, exaggeration: number): SiteFrame | undefined {
  // Engineering area: every asset except catchment polygons (catchments extend far up the basin).
  const pts: number[][] = [];
  for (const f of features) {
    if (f.properties.asset_type === 'catchment') continue;
    const g = f.geometry;
    if (g.type === 'Point') pts.push(g.coordinates);
    else if (g.type === 'LineString') pts.push(...g.coordinates);
    else pts.push(...g.coordinates[0]);
  }
  if (!pts.length) return undefined;
  let west = Math.min(...pts.map(p => p[0])), east = Math.max(...pts.map(p => p[0]));
  let south = Math.min(...pts.map(p => p[1])), north = Math.max(...pts.map(p => p[1]));
  const mx = Math.max((east - west) * 0.12, 0.004), my = Math.max((north - south) * 0.12, 0.004);
  west -= mx; east += mx; south -= my; north += my;
  if (grid) { west = Math.max(west, grid.west); east = Math.min(east, grid.east); south = Math.max(south, grid.south); north = Math.min(north, grid.north); }
  const lon0 = (west + east) / 2, lat0 = (south + north) / 2;
  const kx = EARTH * Math.cos(lat0 * Math.PI / 180) / UNIT, ky = 110_540 / UNIT;
  const elev = features.map(f => f.properties.elevation_m).filter(Number.isFinite);
  let lo = elev.length ? Math.min(...elev) : 0;
  if (grid) {
    for (let j = 0; j <= 24; j++) for (let i = 0; i <= 24; i++) {
      const z = sampleHeight(grid, west + (east - west) * i / 24, south + (north - south) * j / 24);
      if (z !== undefined) lo = Math.min(lo, z);
    }
  }
  const base = Math.floor(lo / 10) * 10 - 10;
  return { lon0, lat0, kx, ky, west, east, south, north, width: (east - west) * kx, depth: (north - south) * ky, base, exaggeration, slabDepth: 6 };
}

/** lon/lat → model x/z. */
export const toXZ = (f: SiteFrame, lon: number, lat: number): [number, number] => [(lon - f.lon0) * f.kx, -(lat - f.lat0) * f.ky];
/** Elevation (m) → model y. */
export const toY = (f: SiteFrame, z: number) => (z - f.base) * f.exaggeration / UNIT;

export function pointInRing(x: number, y: number, ring: Ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Reservoir water levels at this hour (m), keyed by asset code; storage-level fields come from the engine step. */
export function waterLevels(features: AssetFeature[], s?: Step): Map<string, number> {
  const out = new Map<string, number>();
  // Engine slot codes: RES001 is the upper reservoir, RES002 the lower one (every project maps onto the same slots).
  for (const f of features.filter(x => x.properties.asset_type === 'reservoir')) {
    const p = f.properties.design_parameters;
    const fsl = Number(p.full_supply_level_m ?? p.fsl_m ?? NaN);
    const code = f.properties.asset_code;
    const lvl = /RES001$/.test(code) ? s?.upper_level_end_m : /RES002$/.test(code) ? s?.lower_level_end_m : undefined;
    out.set(code, lvl !== undefined && Number.isFinite(lvl) ? lvl : Number.isFinite(fsl) ? fsl : f.properties.elevation_m);
  }
  return out;
}

export interface TerrainSample { heights: Float32Array; valid: Uint8Array; flattened: boolean; minM: number; maxM: number }

/**
 * Block terrain heights (m) on a (SEGMENTS+1)² grid, north row first. Inside reservoir footprints the surface is lowered
 * to 3 m below the simulated water level so the water reads at its true level on a coarse regional DEM (display only;
 * labelled in the UI). Without a DEM every cell is the block base + registry minimum (explicit flat fallback).
 */
export function sampleTerrain(f: SiteFrame, grid: TerrainGrid | undefined, reservoirs: { ring: Ring; level: number }[]): TerrainSample {
  const n = SEGMENTS + 1;
  const heights = new Float32Array(n * n), valid = new Uint8Array(n * n);
  let flattened = false, minM = Infinity, maxM = -Infinity;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const lon = f.west + (f.east - f.west) * i / SEGMENTS, lat = f.north - (f.north - f.south) * j / SEGMENTS;
    let z = grid ? sampleHeight(grid, lon, lat) : undefined;
    const k = j * n + i;
    if (z === undefined) { heights[k] = f.base + 10; continue; }
    for (const r of reservoirs) if (pointInRing(lon, lat, r.ring) && z > r.level - 3) { z = r.level - 3; flattened = true; }
    heights[k] = z; valid[k] = 1; minM = Math.min(minM, z); maxM = Math.max(maxM, z);
  }
  return { heights, valid, flattened, minM: Number.isFinite(minM) ? minM : f.base, maxM: Number.isFinite(maxM) ? maxM : f.base };
}

/** Height (m) of the block surface at lon/lat (bilinear on the sampled grid). */
export function surfaceAt(f: SiteFrame, t: TerrainSample, lon: number, lat: number) {
  const n = SEGMENTS + 1;
  const fx = Math.min(SEGMENTS - 1e-6, Math.max(0, (lon - f.west) / (f.east - f.west) * SEGMENTS));
  const fy = Math.min(SEGMENTS - 1e-6, Math.max(0, (f.north - lat) / (f.north - f.south) * SEGMENTS));
  const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
  const h = (x: number, y: number) => t.heights[y * n + x];
  return (h(x0, y0) * (1 - tx) + h(x0 + 1, y0) * tx) * (1 - ty) + (h(x0, y0 + 1) * (1 - tx) + h(x0 + 1, y0 + 1) * tx) * ty;
}

/** Deterministic pseudo-random generator (mulberry32) so vegetation and buildings never jump between renders. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Points scattered inside a ring (lon/lat), deterministic per seed. */
export function scatter(ring: Ring, count: number, seed: number): [number, number][] {
  const r = rng(seed);
  const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const out: [number, number][] = [];
  for (let tries = 0; out.length < count && tries < count * 20; tries++) {
    const x = x0 + (x1 - x0) * r(), y = y0 + (y1 - y0) * r();
    if (pointInRing(x, y, ring)) out.push([x, y]);
  }
  return out;
}

/** Sun direction from the simulated local hour (IST) and irradiance: daylight only where the engine reports POA > 0. */
export function sunAt(s?: Step) {
  const hour = s?.hour_ist ?? 12;
  const day = (s?.poa_w_m2 ?? 1) > 0 && hour >= 5 && hour <= 19;
  const angle = ((hour - 6) / 12) * Math.PI; // 0 at 06:00, π at 18:00
  const elevation = Math.max(-0.3, Math.sin(angle));
  return { day, elevation, azimuth: angle, hour };
}
