# UI upgrade: asset and licence manifest

Everything the UI upgrade (U0–U11) added or can load, with its licence. No paid service is required; nothing here
sends project data to a third party. Versions are the ranges in `apps/web/package.json`.

## Bundled with the app

| Asset | Use | Licence | Notes |
|---|---|---|---|
| Inter (`@fontsource-variable/inter`) | UI text | SIL OFL 1.1 | Self-hosted, no font CDN |
| Space Grotesk (`@fontsource-variable/space-grotesk`) | Headings and numerals | SIL OFL 1.1 | Self-hosted |
| JetBrains Mono (`@fontsource-variable/jetbrains-mono`) | Values and code | SIL OFL 1.1 | Self-hosted |
| CesiumJS (`cesium`) | Globe, terrain, GIS | Apache-2.0 | Includes third-party notices in its package |
| Natural Earth II imagery (shipped inside CesiumJS) | Default offline basemap on the GIS map | Public domain | Natural Earth terms |
| three, @react-three/fiber, @react-three/drei | Site block, twins, asset viewer | MIT | |
| postprocessing, @react-three/postprocessing | Bloom / AO in high presets | Zlib (postprocessing), MIT (R3F wrapper) | |
| motion | UI transitions | MIT | Respects reduced motion |
| ECharts (`echarts`) | Charts | Apache-2.0 | |
| lucide-react | Icons | ISC | |
| Project engineering terrain (DEM) | Terrain, hillshade, thumbnails | Project data | Comes from the project's own upload; never sent outside |

No images, 3D models, sound files or video were added to the repository. Intelligent Audio (A0–A7) generates every
sound in the browser with original code; the per-sound provenance is in `apps/web/public/audio/ASSET_LICENSES.json`. Site-block and asset-viewer geometry is generated
in code and labelled illustrative.

## Optional external basemaps (opt-in, consent required, off in Offline mode)

| Provider | Licence / terms | Restriction to note |
|---|---|---|
| Esri World Imagery, World Imagery hybrid (with Reference/World_Boundaries_and_Places), World Topo Map, World Street Map, World Terrain Base, Light and Dark Gray Canvas | Esri terms of use, attribution required | Check Esri terms before commercial or high-volume use |
| EOX Sentinel-2 cloudless 2020 | CC BY-NC-SA 4.0 | **Non-commercial only**; attribution "Sentinel-2 cloudless by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020)" |
| OpenTopoMap | CC BY-SA 3.0 (map style), data © OpenStreetMap contributors | Fair-use tile policy |
| OpenStreetMap standard tiles | Data ODbL; tile usage policy | Not for heavy use; attribution required |
| CARTO basemaps (Dark Matter, Positron, Voyager) | CARTO terms, data © OpenStreetMap contributors | Attribution required; free tier limits |
| Cesium ion (only if `VITE_CESIUM_ION_TOKEN` is set): Bing aerial, aerial with labels, road; Sentinel-2; Blue Marble; Earth at night (Cesium's default imagery) | Cesium ion terms; Bing Maps terms through ion | Token is the user's; never committed. Usage counts against the token's ion quota |
| Not included: Google map tiles (`mt*.google.com`) | Google Maps Platform terms | Direct tile URLs are not permitted; Google requires the keyed Map Tiles API, a paid service |

Each provider shows its attribution on the map while active. Tile requests reveal the viewed area to the provider,
which is why consent is asked first; project files are never uploaded.

## Reference material

The reference video (`reference video for ui inspiration.mp4`) was used only as a quality bar. After review (U12) the
elements that resembled it were replaced with HydroGrid's own designs: the globe-to-India intro became the closed-loop
diagram, the grass-and-soil terrain slab became a clay survey model with contours and graphite cut faces, the solid
brown reservoir section became a drawing-office section, and the cyan-on-navy theme became graphite with an indigo
accent. No frames, assets or code from the video are in the app. The HydroGrid mark (`components/Logo.tsx`) is original.
