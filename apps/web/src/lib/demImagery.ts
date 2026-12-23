import type { TerrainGrid } from './terrain.ts';

/**
 * Hillshade + hypsometric tint of a display DEM, rendered locally to a PNG data URL (no network). Used as the
 * "engineering" basemap so 2D views show the version's real (uploaded or built-in synthetic) relief. NoData stays transparent.
 */
export function hillshadeDataUrl(g: TerrainGrid, theme: 'dark' | 'light' = 'dark'): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const { width: w, height: h } = g;
  const z = g.heights_m;
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  const img = ctx.createImageData(w, h);
  const lo = g.min_m ?? 0, hi = g.max_m ?? lo + 1, span = Math.max(1, hi - lo);
  // Cell size in metres (approximate, from the grid's geographic extent) so the shading slope is physical.
  const midLat = ((g.north + g.south) / 2) * Math.PI / 180;
  const dx = ((g.east - g.west) / Math.max(1, w - 1)) * 111_320 * Math.cos(midLat);
  const dy = ((g.north - g.south) / Math.max(1, h - 1)) * 110_540;
  const az = 315 * Math.PI / 180, alt = 45 * Math.PI / 180;
  const at = (x: number, y: number) => z[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  const ramp = theme === 'dark'
    ? [[14, 38, 52], [28, 64, 66], [64, 86, 62], [104, 96, 70], [150, 138, 118]]
    : [[196, 222, 200], [170, 204, 160], [214, 200, 150], [190, 160, 120], [236, 230, 220]];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, c = at(x, y);
    if (c == null) { img.data[i + 3] = 0; continue; }
    const e = at(x + 1, y) ?? c, wv = at(x - 1, y) ?? c, n = at(x, y - 1) ?? c, s = at(x, y + 1) ?? c;
    const gx = (e - wv) / (2 * dx), gy = (s - n) / (2 * dy);
    const slope = Math.atan(Math.hypot(gx, gy) * 3);
    const aspect = Math.atan2(gy, -gx);
    const shade = Math.max(0, Math.cos(alt) * Math.cos(slope) + Math.sin(alt) * Math.sin(slope) * Math.cos(az - aspect));
    const t = Math.min(0.999, Math.max(0, (c - lo) / span)) * (ramp.length - 1);
    const k = Math.floor(t), f = t - k;
    for (let ch = 0; ch < 3; ch++) img.data[i + ch] = Math.round((ramp[k][ch] * (1 - f) + ramp[k + 1][ch] * f) * (0.45 + 0.75 * shade));
    img.data[i + 3] = 235;
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

/** Elevation profile along a straight line (lon/lat ends), `n` samples; null where the DEM has no data. */
export function profile(g: TerrainGrid, a: [number, number], b: [number, number], sample: (g: TerrainGrid, lon: number, lat: number) => number | undefined, n = 160) {
  const R = 6_371_000, rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad;
  const hav = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  const length = 2 * R * Math.asin(Math.sqrt(hav));
  const points = Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    const lon = a[0] + (b[0] - a[0]) * t, lat = a[1] + (b[1] - a[1]) * t;
    return { d: length * t, z: sample(g, lon, lat) ?? null, lon, lat };
  });
  return { length, points };
}
