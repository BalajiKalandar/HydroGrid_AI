/**
 * Display DEM on a regular WGS84 grid (rows north -> south): HG-001's synthetic DEM, or a grid resampled from a project's
 * own uploaded DEM at freeze time (`GET /api/versions/:id/terrain`). Cells without data are null.
 */
export interface TerrainGrid {
  crs: 'EPSG:4326'; west: number; south: number; east: number; north: number; width: number; height: number;
  heights_m: (number | null)[]; vertical_datum_id: string | null; provenance: string; min_m: number | null; max_m: number | null; note: string;
  source_crs?: string; source_resolution_m?: number[]; source_size?: number[];
}
/** Where a version's display terrain comes from; `flat_fallback` carries the reason shown to the user. */
export interface VersionTerrain { available: boolean; source: 'builtin_synthetic' | 'project_dem' | 'flat_fallback'; grid: TerrainGrid | null; reason?: string }

/** Bilinear height at lon/lat (degrees); undefined outside the grid. */
export function sampleHeight(g: TerrainGrid, lon: number, lat: number): number | undefined {
  if (lon < g.west || lon > g.east || lat < g.south || lat > g.north) return undefined;
  const fx = (lon - g.west) / (g.east - g.west) * (g.width - 1);
  const fy = (g.north - lat) / (g.north - g.south) * (g.height - 1);
  const x0 = Math.min(Math.floor(fx), g.width - 2), y0 = Math.min(Math.floor(fy), g.height - 2);
  const tx = fx - x0, ty = fy - y0;
  const at = (x: number, y: number) => g.heights_m[y * g.width + x];
  if ([at(x0, y0), at(x0 + 1, y0), at(x0, y0 + 1), at(x0 + 1, y0 + 1)].some(v => v == null)) return undefined;
  const top = at(x0, y0)! * (1 - tx) + at(x0 + 1, y0)! * tx;
  const bottom = at(x0, y0 + 1)! * (1 - tx) + at(x0 + 1, y0 + 1)! * tx;
  return top * (1 - ty) + bottom * ty;
}

/** Display height matching the map's relief convention: (z - base) * exaggeration; 0 outside the synthetic domain. */
export function displayHeight(g: TerrainGrid, lon: number, lat: number, baseM: number, exaggeration: number): number {
  const z = sampleHeight(g, lon, lat);
  return z === undefined ? 0 : Math.max(0, z - baseM) * exaggeration;
}
