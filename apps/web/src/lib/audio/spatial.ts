/**
 * Spatial helpers (A6), pure. GIS sources are converted from geodetic coordinates to Earth-centred metres before any
 * distance or panning (never degrees as metres); 3D twins use their own scene units, which are representative and
 * not verified metres, so attenuation there is relative. No propagation, occlusion or sound-pressure modelling.
 */
export type Vec3 = [number, number, number];

const A = 6378137, F = 1 / 298.257223563, E2 = F * (2 - F);
/** WGS84 geodetic (degrees, metres) → ECEF metres. */
export function ecef(lonDeg: number, latDeg: number, h = 0): Vec3 {
  const lon = (lonDeg * Math.PI) / 180, lat = (latDeg * Math.PI) / 180;
  const n = A / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
  return [(n + h) * Math.cos(lat) * Math.cos(lon), (n + h) * Math.cos(lat) * Math.sin(lon), (n * (1 - E2) + h) * Math.sin(lat)];
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.sqrt(dot(a, a));

export interface Listener { position: Vec3; right: Vec3 }
export interface SpatialResult { pan: number; gain: number; distance: number }

/**
 * Stereo pan (−1…1) from the source direction projected on the listener's right vector, and an inverse-distance
 * gain clamped to [floor, 1]. `ref` is the distance at full gain, `max` where the floor is reached.
 */
export function panGain(l: Listener, source: Vec3, ref: number, max: number, floor = 0.08): SpatialResult {
  const d = sub(source, l.position);
  const distance = len(d);
  const rl = len(l.right) || 1;
  const pan = distance > 1e-6 ? Math.max(-1, Math.min(1, dot(d, l.right) / (distance * rl))) : 0;
  const g = distance <= ref ? 1 : ref / (ref + (distance - ref) * 1.0);
  const gain = distance >= max ? floor : Math.max(floor, Math.min(1, g));
  return { pan: Math.round(pan * 1000) / 1000, gain: Math.round(gain * 1000) / 1000, distance };
}

/** Keep the strongest `limit` sources; quieter ones are aggregated into the non-spatial bed by the manager. */
export function strongest<T extends { gain: number }>(entries: [string, T][], limit: number): Map<string, T> {
  return new Map([...entries].sort((a, b) => b[1].gain - a[1].gain).slice(0, limit));
}
