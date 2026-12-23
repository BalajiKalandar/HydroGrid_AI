import * as Cesium from 'cesium';

/**
 * U2 basemap catalogue. "engineering" is fully local (themed globe + hillshade of the version's own DEM). Every other entry
 * requests public tiles from a third party: the request reveals the viewed area (never project data), so they are opt-in
 * (Settings → Map tiles) and unavailable in the Offline quality preset. Cesium ion appears only when a restricted public
 * token is configured (VITE_CESIUM_ION_TOKEN); no paid service is activated by HydroGrid.
 */
export interface Basemap {
  id: string; label: string; hint: string; external: boolean; credit: string; swatch: string;
  make?: () => Promise<Cesium.ImageryProvider> | Cesium.ImageryProvider;
}

const ION_TOKEN = (import.meta.env.VITE_CESIUM_ION_TOKEN as string | undefined)?.trim() || undefined;
export const ionConfigured = !!ION_TOKEN;

const xyz = (url: string, credit: string, maximumLevel = 18, subdomains?: string[]) => () =>
  new Cesium.UrlTemplateImageryProvider({ url, credit, maximumLevel, subdomains });

export const BASEMAPS: Basemap[] = [
  { id: 'engineering', label: 'Engineering', hint: 'Local only: themed ground and the version DEM hillshade', external: false, credit: 'HydroGrid (local)', swatch: 'linear-gradient(135deg,#0c1520,#16324a)' },
  { id: 'globe', label: 'Natural Earth', hint: 'Bundled with CesiumJS (local, offline); world scale only', external: false, swatch: 'linear-gradient(135deg,#1d3b5c,#4f6b3a,#8a7a55)',
    credit: 'Natural Earth II (public domain), bundled with CesiumJS',
    make: () => Cesium.TileMapServiceImageryProvider.fromUrl(Cesium.buildModuleUrl('Assets/Textures/NaturalEarthII')) },
  { id: 'imagery', label: 'Satellite imagery', hint: 'Esri World Imagery', external: true, swatch: 'linear-gradient(135deg,#1f3b2c,#5a6b3e,#2b4a5c)',
    credit: 'Imagery © Esri, Maxar, Earthstar Geographics and the GIS User Community',
    make: xyz('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', 'Esri World Imagery', 19) },
  { id: 'sentinel', label: 'Sentinel-2 cloudless', hint: 'EOX s2cloudless 2020 (10 m)', external: true, swatch: 'linear-gradient(135deg,#3d5a3a,#8a7f5a,#4b6b7a)',
    credit: 'Sentinel-2 cloudless 2020 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020), CC BY-NC-SA 4.0',
    make: xyz('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg', 'EOX Sentinel-2 cloudless', 15) },
  { id: 'topo', label: 'Topographic', hint: 'OpenTopoMap contours and relief', external: true, swatch: 'linear-gradient(135deg,#e8e2c8,#b9c99a,#8fb0c9)',
    credit: 'Map data © OpenStreetMap contributors, SRTM; style © OpenTopoMap (CC BY-SA)',
    make: xyz('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', 'OpenTopoMap', 17, ['a', 'b', 'c']) },
  { id: 'streets', label: 'Streets', hint: 'OpenStreetMap standard', external: true, swatch: 'linear-gradient(135deg,#f2efe9,#cfe3c4,#aad3df)',
    credit: '© OpenStreetMap contributors (ODbL)', make: xyz('https://tile.openstreetmap.org/{z}/{x}/{y}.png', 'OpenStreetMap', 19) },
  { id: 'dark', label: 'Dark canvas', hint: 'CARTO Dark Matter', external: true, swatch: 'linear-gradient(135deg,#0e0e10,#262a30)',
    credit: '© OpenStreetMap contributors © CARTO', make: xyz('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png', 'CARTO', 19, ['a', 'b', 'c', 'd']) },
  ...(ION_TOKEN ? [{ id: 'ion', label: 'Cesium ion imagery', hint: 'Bing Maps aerial via Cesium ion (configured token)', external: true, swatch: 'linear-gradient(135deg,#203a2a,#3f5f7a)',
    credit: 'Cesium ion · Bing Maps', make: () => { Cesium.Ion.defaultAccessToken = ION_TOKEN; return Cesium.IonImageryProvider.fromAssetId(2); } } as Basemap] : []),
];

export const basemapById = (id: string) => BASEMAPS.find(b => b.id === id) ?? BASEMAPS[0];
