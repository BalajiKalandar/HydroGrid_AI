import * as Cesium from 'cesium';
import { displayHeight, type TerrainGrid } from './terrain.ts';

const TILE = 33;

/** Cesium terrain from the synthetic grid; no network tiles, no ion credentials. */
export function syntheticTerrainProvider(g: TerrainGrid, baseM: number, exaggeration: number) {
  const scheme = new Cesium.GeographicTilingScheme();
  const domain = Cesium.Rectangle.fromDegrees(g.west, g.south, g.east, g.north);
  return new Cesium.CustomHeightmapTerrainProvider({
    width: TILE, height: TILE, tilingScheme: scheme,
    callback: (x, y, level) => {
      const r = scheme.tileXYToRectangle(x, y, level);
      const heights = new Float32Array(TILE * TILE);
      if (!Cesium.Rectangle.intersection(r, domain)) return heights;
      for (let j = 0; j < TILE; j++) {
        const lat = Cesium.Math.toDegrees(r.north - (r.north - r.south) * j / (TILE - 1));
        for (let i = 0; i < TILE; i++) {
          const lon = Cesium.Math.toDegrees(r.west + (r.east - r.west) * i / (TILE - 1));
          heights[j * TILE + i] = displayHeight(g, lon, lat, baseM, exaggeration);
        }
      }
      return heights;
    },
  });
}
