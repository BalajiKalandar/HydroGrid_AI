// Frontend-specific headless checks (F2 map views; extensions: F3 equipment twins, F4 intelligence views). Runs inside the visual-check image:
//   docker compose -p hydrogrid-fe-visual -f tools/visual-check/compose.yaml run --rm \
//     -v "$PWD/tools/frontend-stack:/fe" -e WEB_PORT=25174 -e API_PORT=23001 browser node /fe/check-frontend.mjs
// Screenshots go to tools/visual-check/output/fe-*.png (git-ignored); exit code non-zero on any issue.
import { writeFileSync } from 'node:fs';
import { chromium } from '/check/node_modules/playwright/index.mjs';
import { startProxy } from '/check/proxy.mjs';

const OUT = '/check/output';
const WEB_PORT = Number(process.env.WEB_PORT ?? 25174);
const API_PORT = Number(process.env.API_PORT ?? 23001);
await startProxy([WEB_PORT, API_PORT], process.env.TARGET_HOST ?? 'host.docker.internal');
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1300 } });
const issues = [];
let stage = 'startup';
page.on('console', m => { if (m.type() === 'error') issues.push({ stage, kind: 'console', text: m.text().slice(0, 400) }); });
page.on('pageerror', e => issues.push({ stage, kind: 'pageerror', text: String(e).slice(0, 400) }));
page.on('response', r => { if (r.status() >= 400) issues.push({ stage, kind: 'http', text: `${r.status()} ${r.url()}` }); });
const settle = ms => page.waitForTimeout(ms);
const shots = [];
const shoot = async name => { const file = `fe-${name}.png`; await page.screenshot({ path: `${OUT}/${file}` }); shots.push(file); };
const selectRun = async label => {
  const runSelect = page.locator('select[aria-label="Simulation run"]');
  await runSelect.locator('option').first().waitFor({ state: 'attached', timeout: 60_000 });
  const value = await runSelect.evaluate((el, l) => [...el.options].find(o => o.text.includes(l))?.value, label);
  if (!value) throw new Error(`run ${label} not found`);
  await runSelect.selectOption(value);
  await settle(2500);
};
const toHour = async hour => {
  // U1 timeline: the hour control is a role="slider" element; focus it explicitly so keys never reach the <select>.
  await page.keyboard.press('Escape');
  const slider = page.locator('[role="slider"][aria-label="Simulation hour"]');
  await slider.focus();
  await slider.press('Home');
  for (let i = 1; i < hour; i++) await slider.press('ArrowRight');
  await settle(500);
};

try {
  await page.goto(`http://localhost:${WEB_PORT}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.locator('[data-api-ready="true"]').first().waitFor({ timeout: 120_000 });
  stage = 'map-2d';
  await selectRun('SCN-004 · Water priority');
  await toHour(8);
  await settle(6000);
  await shoot('map-2d-pumping');
  // Hover the return pipeline label region is canvas-only; hover the map centre instead and require a tooltip somewhere on a sweep.
  const box = await page.locator('.cesium-widget canvas').first().boundingBox();
  let tooltip = false;
  for (let i = 0; i < 40 && !tooltip; i++) {
    await page.mouse.move(box.x + box.width * (0.2 + 0.6 * ((i * 7) % 40) / 40), box.y + box.height * (0.25 + 0.5 * ((i * 13) % 40) / 40));
    await settle(150);
    tooltip = (await page.locator('text=/Engine field|Phase/').count()) > 0;
  }
  if (!tooltip) issues.push({ stage, kind: 'hover', text: 'no map tooltip found while sweeping the map' });
  await shoot('map-2d-hover');
  stage = 'map-3d';
  await page.getByRole('button', { name: '3D relief' }).click();
  await settle(6000);
  await shoot('map-3d-relief');
  stage = 'map-grid-priority';
  await page.getByRole('button', { name: '2D map' }).click();
  await selectRun('SCN-004 · Grid priority');
  await toHour(8);
  await settle(5000);
  await shoot('map-2d-export');
  stage = 'playback';
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await settle(2500);
  const hourText = await page.locator('text=/^Hour \\d+/').first().innerText();
  if (/^Hour 8\b/.test(hourText)) issues.push({ stage, kind: 'playback', text: `timeline did not advance (${hourText})` });
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await shoot('map-playback');
  // FE_EXTRA: comma-separated extension modules, e.g. /fe/check-twins.mjs,/fe/check-intelligence.mjs
  for (const extra of (process.env.FE_EXTRA ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
    const mod = await import(extra);
    await mod.default({ page, settle, shoot, issues, selectRun, toHour, setStage: s => { stage = s; } });
  }
} catch (error) {
  issues.push({ stage, kind: 'exception', text: String(error).slice(0, 600) });
  await shoot('failure').catch(() => {});
} finally {
  await browser.close();
}
writeFileSync(`${OUT}/fe-report.json`, JSON.stringify({ checked_at_utc: new Date().toISOString(), screenshots: shots, issues }, null, 2));
console.log(`frontend check: screenshots ${shots.length}, issues ${issues.length}`);
for (const i of issues) console.log(`  [${i.stage}] ${i.kind}: ${i.text}`);
process.exit(issues.length ? 1 : 0);
