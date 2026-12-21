import { cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Cesium loads workers and static assets at runtime from CESIUM_BASE_URL (/cesium/, set in index.html).
const cesiumBuild = path.join(path.dirname(createRequire(import.meta.url).resolve('cesium/package.json')), 'Build', 'Cesium');
const MIME: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.xml': 'application/xml', '.glb': 'model/gltf-binary' };

function cesiumStatic(): Plugin {
  let outDir = 'dist';
  return {
    name: 'hydrogrid-cesium-static',
    configResolved(config) { outDir = path.resolve(config.root, config.build.outDir); },
    configureServer(server) {
      server.middlewares.use('/cesium', (req, res, next) => {
        const file = path.normalize(path.join(cesiumBuild, decodeURIComponent((req.url ?? '/').split('?')[0])));
        if (!file.startsWith(cesiumBuild) || !existsSync(file) || statSync(file).isDirectory()) return next();
        res.setHeader('Content-Type', MIME[path.extname(file)] ?? 'application/octet-stream');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      for (const dir of ['Workers', 'Assets', 'Widgets', 'ThirdParty']) {
        cpSync(path.join(cesiumBuild, dir), path.join(outDir, 'cesium', dir), { recursive: true });
      }
    },
  };
}

export default defineConfig({
  envDir: '../..',
  plugins: [react(), tailwindcss(), cesiumStatic()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  build: { chunkSizeWarningLimit: 6000 },
});
