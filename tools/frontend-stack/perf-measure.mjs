// Frontend performance measurement (production build served by `vite preview`). Runs in the visual-check image:
//   docker compose -p hydrogrid-fe-visual -f tools/visual-check/compose.yaml run --rm -v "$PWD/tools/frontend-stack:/fe:ro" \
//     -e WEB_PORT=25174 -e API_PORT=23001 -e LABEL=after browser node /fe/perf-measure.mjs
// Reports JS bytes, time to app shell and to map canvas, and main-thread task time over 5 s in idle states
// (headless Chromium renders WebGL in software, so render loops show up as CPU time). Writes /check/output/perf-<label>.json.
import { writeFileSync } from 'node:fs';
import { chromium } from '/check/node_modules/playwright/index.mjs';
import { startProxy } from '/check/proxy.mjs';
const t0 = Date.now();

const WEB_PORT = Number(process.env.WEB_PORT ?? 25174), API_PORT = Number(process.env.API_PORT ?? 23001), LABEL = process.env.LABEL ?? 'run';
await startProxy([WEB_PORT, API_PORT], process.env.TARGET_HOST ?? 'host.docker.internal');
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Performance.enable');
let jsBytes = 0, jsFiles = 0;
cdp.on('Network.loadingFinished', () => {});
page.on('response', async r => {
  if (r.url().startsWith(`http://localhost:${WEB_PORT}/assets/`) && r.url().endsWith('.js')) {
    jsFiles++; const size = await r.request().sizes().catch(() => null); jsBytes += size?.responseBodySize ?? Number(r.headers()['content-length'] ?? 0);
  }
});
const task = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration').value;
// Fraction of an element's area inside both the viewport and the scrolling <main> (what IntersectionObserver sees).
const visibleFraction = sel => page.evaluate(s => {
  const el = document.querySelector(s); if (!el) return null;
  const r = el.getBoundingClientRect(), m = document.querySelector('main').getBoundingClientRect();
  const h = Math.max(0, Math.min(r.bottom, m.bottom, innerHeight) - Math.max(r.top, m.top, 0));
  return Math.round(100 * h / Math.max(1, r.height)) / 100;
}, sel);
const idleCpu = async (ms = 5000) => { const a = await task(); await page.waitForTimeout(ms); return Math.round(((await task()) - a) / (ms / 1000) * 1000); }; // ms CPU per s
const result = { label: LABEL, measured_at_utc: new Date().toISOString() };
const log = m => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)} s] ${m}`);
setTimeout(() => { console.log('TIMEOUT', JSON.stringify(result)); process.exit(2); }, 300_000).unref();
log('goto');
await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: 'domcontentloaded' });
await page.locator('[data-api-ready="true"]').first().waitFor({ timeout: 120_000 });
result.shell_ready_ms = Date.now() - t0; log('shell ready');
await page.locator('.cesium-widget canvas').first().waitFor({ timeout: 120_000 });
result.map_canvas_ms = Date.now() - t0; log('map canvas');
await page.waitForTimeout(8000); // let map entities, workers and flows settle before measuring idle cost
result.initial_js_kb = Math.round(jsBytes / 1024); result.initial_js_files = jsFiles;
const main = page.locator('main');
result.map_visible_fraction = await visibleFraction('.cesium-widget');
result.cpu_overview_map_visible_ms_per_s = await idleCpu(); log('cpu map visible');
// A short viewport so scrolling to the end really takes the 600 px map (and later the twin) out of view.
await page.setViewportSize({ width: 1600, height: 560 });
await main.evaluate(el => el.scrollTo(0, el.scrollHeight));
await page.waitForTimeout(800);
result.map_offscreen_visible_fraction = await visibleFraction('.cesium-widget');
result.cpu_overview_map_offscreen_ms_per_s = await idleCpu();
await page.getByRole('button', { name: 'Watershed and Reservoir', exact: true }).click();
await page.locator('[data-twin] canvas').first().waitFor({ timeout: 120_000 });
await page.waitForTimeout(3000);
await main.evaluate(el => el.scrollTo(0, el.scrollHeight));
await page.waitForTimeout(800);
result.twin_offscreen_visible_fraction = await visibleFraction('[data-twin]');
result.twin_offscreen_frameloop = await page.locator('[data-twin]').first().getAttribute('data-frameloop');
result.cpu_p1_twin_offscreen_ms_per_s = await idleCpu();
await page.setViewportSize({ width: 1600, height: 1000 });
await page.locator('[data-twin]').first().scrollIntoViewIfNeeded();
await page.waitForTimeout(800);
result.twin_visible_frameloop = await page.locator('[data-twin]').first().getAttribute('data-frameloop');
result.cpu_p1_twin_visible_ms_per_s = await idleCpu();
result.total_js_kb_after_visits = Math.round(jsBytes / 1024); result.total_js_files_after_visits = jsFiles;
await browser.close();
writeFileSync(`/check/output/perf-${LABEL}.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
// The in-container port proxy keeps Node alive; exit explicitly like the other check scripts.
process.exit(0);
