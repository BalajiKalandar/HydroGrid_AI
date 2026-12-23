import * as Cesium from 'cesium';

/**
 * U2 basemap catalogue. "engineering" is fully local (themed globe + hillshade of the version's own DEM). Every other entry
 * requests public tiles from a third party: the request reveals the viewed area (never project data), so they are opt-in
 * (Settings → Map tiles) and unavailable in the Offline quality preset. Cesium ion appears only when a restricted public
 * token is configured (VITE_CESIUM_ION_TOKEN); no paid service is activated by HydroGrid.
 */
export type BasemapGroup = 'Local' | 'Esri' | 'Open data' | 'Cesium ion';
export interface Basemap {
  id: string; label: string; hint: string; external: boolean; credit: string; swatch: string; group: BasemapGroup;
  make?: () => Promise<Cesium.ImageryProvider> | Cesium.ImageryProvider;
  /** Optional transparent layer drawn on top (place names and boundaries for "hybrid" maps). */
  overlay?: () => Promise<Cesium.ImageryProvider> | Cesium.ImageryProvider;
}

const ION_TOKEN = (import.meta.env.VITE_CESIUM_ION_TOKEN as string | undefined)?.trim() || undefined;
export const ionConfigured = !!ION_TOKEN;

const xyz = (url: string, credit: string, maximumLevel = 18, subdomains?: string[]) => () =>
  new Cesium.UrlTemplateImageryProvider({ url, credit, maximumLevel, subdomains });
/** Esri public basemap services (ArcGIS Online "World_*" tile services; attribution required, see each credit). */
const esri = (service: string, maximumLevel = 19) => xyz(`https://server.arcgisonline.com/ArcGIS/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`, `Esri ${service}`, maximumLevel);
const ESRI_CREDIT = 'Esri, HERE, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors and the GIS User Community';
/** Cesium ion assets (Cesium's default BaseLayerPicker imagery); listed only when a restricted token is configured. */
const ion = (assetId: number) => () => { Cesium.Ion.defaultAccessToken = ION_TOKEN!; return Cesium.IonImageryProvider.fromAssetId(assetId); };
const CARTO = (style: string) => xyz(`https://{s}.basemaps.cartocdn.com/${style}/{z}/{x}/{y}.png`, 'CARTO', 19, ['a', 'b', 'c', 'd']);

export const BASEMAPS: Basemap[] = [
  { id: 'engineering', group: 'Local', label: 'Engineering', hint: 'Local only: themed ground and the version DEM hillshade', external: false, credit: 'HydroGrid (local)', swatch: 'linear-gradient(135deg,#0c1520,#16324a)' },
  { id: 'globe', group: 'Local', label: 'Natural Earth', hint: 'Bundled with CesiumJS (local, offline); world scale only', external: false, swatch: 'linear-gradient(135deg,#1d3b5c,#4f6b3a,#8a7a55)',
    credit: 'Natural Earth II (public domain), bundled with CesiumJS',
    make: () => Cesium.TileMapServiceImageryProvider.fromUrl(Cesium.buildModuleUrl('Assets/Textures/NaturalEarthII')) },
  { id: 'imagery', group: 'Esri', label: 'Satellite imagery', hint: 'Esri World Imagery', external: true, swatch: 'linear-gradient(135deg,#1f3b2c,#5a6b3e,#2b4a5c)',
    credit: 'Imagery © Esri, Maxar, Earthstar Geographics and the GIS User Community', make: esri('World_Imagery') },
  { id: 'imagery-hybrid', group: 'Esri', label: 'Satellite hybrid', hint: 'Esri World Imagery with place names and boundaries', external: true, swatch: 'linear-gradient(135deg,#1f3b2c,#5a6b3e,#d8d2b8)',
    credit: 'Imagery © Esri, Maxar, Earthstar Geographics; reference layer © Esri and the GIS User Community', make: esri('World_Imagery'),
    overlay: esri('Reference/World_Boundaries_and_Places') },
  { id: 'esri-topo', group: 'Esri', label: 'Esri topographic', hint: 'Esri World Topographic Map', external: true, swatch: 'linear-gradient(135deg,#efe9d6,#c9d6a8,#a9c4d6)',
    credit: ESRI_CREDIT, make: esri('World_Topo_Map') },
  { id: 'esri-streets', group: 'Esri', label: 'Esri streets', hint: 'Esri World Street Map', external: true, swatch: 'linear-gradient(135deg,#f4f1ea,#e5c98f,#b8d4e8)',
    credit: ESRI_CREDIT, make: esri('World_Street_Map') },
  { id: 'esri-terrain', group: 'Esri', label: 'Esri terrain', hint: 'Esri World Terrain Base (shaded relief, max zoom 13)', external: true, swatch: 'linear-gradient(135deg,#d9d4c2,#a8a28c,#7d7766)',
    credit: 'Esri, USGS, NOAA', make: esri('World_Terrain_Base', 13) },
  { id: 'esri-light', group: 'Esri', label: 'Light gray canvas', hint: 'Esri World Light Gray Base (max zoom 16)', external: true, swatch: 'linear-gradient(135deg,#f2f2f0,#d4d4d0)',
    credit: ESRI_CREDIT, make: esri('Canvas/World_Light_Gray_Base', 16) },
  { id: 'esri-dark', group: 'Esri', label: 'Dark gray canvas', hint: 'Esri World Dark Gray Base (max zoom 16)', external: true, swatch: 'linear-gradient(135deg,#2a2a2c,#4a4a4e)',
    credit: ESRI_CREDIT, make: esri('Canvas/World_Dark_Gray_Base', 16) },
  { id: 'sentinel', group: 'Open data', label: 'Sentinel-2 cloudless', hint: 'EOX s2cloudless 2020 (10 m)', external: true, swatch: 'linear-gradient(135deg,#3d5a3a,#8a7f5a,#4b6b7a)',
    credit: 'Sentinel-2 cloudless 2020 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020), CC BY-NC-SA 4.0',
    make: xyz('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg', 'EOX Sentinel-2 cloudless', 15) },
  { id: 'topo', group: 'Open data', label: 'Topographic', hint: 'OpenTopoMap contours and relief', external: true, swatch: 'linear-gradient(135deg,#e8e2c8,#b9c99a,#8fb0c9)',
    credit: 'Map data © OpenStreetMap contributors, SRTM; style © OpenTopoMap (CC BY-SA)',
    make: xyz('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', 'OpenTopoMap', 17, ['a', 'b', 'c']) },
  { id: 'streets', group: 'Open data', label: 'Streets', hint: 'OpenStreetMap standard', external: true, swatch: 'linear-gradient(135deg,#f2efe9,#cfe3c4,#aad3df)',
    credit: '© OpenStreetMap contributors (ODbL)', make: xyz('https://tile.openstreetmap.org/{z}/{x}/{y}.png', 'OpenStreetMap', 19) },
  { id: 'dark', group: 'Open data', label: 'Dark canvas', hint: 'CARTO Dark Matter', external: true, swatch: 'linear-gradient(135deg,#0e0e10,#262a30)',
    credit: '© OpenStreetMap contributors © CARTO', make: CARTO('dark_all') },
  { id: 'carto-light', group: 'Open data', label: 'Light canvas', hint: 'CARTO Positron', external: true, swatch: 'linear-gradient(135deg,#fafaf8,#e3e6ea)',
    credit: '© OpenStreetMap contributors © CARTO', make: CARTO('light_all') },
  { id: 'carto-voyager', group: 'Open data', label: 'Voyager', hint: 'CARTO Voyager (streets, muted colours)', external: true, swatch: 'linear-gradient(135deg,#f5f3ef,#f3d9a4,#b5d0e0)',
    credit: '© OpenStreetMap contributors © CARTO', make: CARTO('rastertiles/voyager') },
  ...(ION_TOKEN ? ([
    { id: 'ion', label: 'Bing aerial', hint: 'Bing Maps aerial via Cesium ion (asset 2)', swatch: 'linear-gradient(135deg,#203a2a,#3f5f7a)', credit: 'Cesium ion · Bing Maps', make: ion(2) },
    { id: 'ion-aerial-labels', label: 'Bing aerial + labels', hint: 'Bing Maps aerial with labels via Cesium ion (asset 3)', swatch: 'linear-gradient(135deg,#203a2a,#3f5f7a,#d8d2b8)', credit: 'Cesium ion · Bing Maps', make: ion(3) },
    { id: 'ion-road', label: 'Bing road', hint: 'Bing Maps road via Cesium ion (asset 4)', swatch: 'linear-gradient(135deg,#f1eee8,#f4d27a,#9cc3e0)', credit: 'Cesium ion · Bing Maps', make: ion(4) },
    { id: 'ion-sentinel', label: 'Sentinel-2 (ion)', hint: 'Sentinel-2 mosaic via Cesium ion (asset 3954)', swatch: 'linear-gradient(135deg,#3d5a3a,#8a7f5a)', credit: 'Cesium ion · contains modified Copernicus Sentinel data', make: ion(3954) },
    { id: 'ion-bluemarble', label: 'Blue Marble', hint: 'NASA Blue Marble via Cesium ion (asset 3845)', swatch: 'linear-gradient(135deg,#0b2a4a,#3a6a3a)', credit: 'Cesium ion · NASA Blue Marble', make: ion(3845) },
    { id: 'ion-night', label: 'Earth at night', hint: 'NASA Black Marble via Cesium ion (asset 3812)', swatch: 'linear-gradient(135deg,#05070d,#3a3320)', credit: 'Cesium ion · NASA Earth at Night', make: ion(3812) },
  ].map(b => ({ ...b, group: 'Cesium ion' as const, external: true }))) : []),
];

export const BASEMAP_GROUPS: BasemapGroup[] = ['Local', 'Esri', 'Open data', 'Cesium ion'];
export const basemapById = (id: string) => BASEMAPS.find(b => b.id === id) ?? BASEMAPS[0];
