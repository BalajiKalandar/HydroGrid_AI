// Headless smoke check of the HydroGrid web UI: visits every screen, captures screenshots and fails on
// console errors, page errors, failed requests, HTTP >= 400 or a Cesium WebGL error panel.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { startProxy } from './proxy.mjs';

const OUT = '/check/output';
const WEB_PORT = Number(process.env.WEB_PORT ?? 5173);
const API_PORT = Number(process.env.API_PORT ?? 3001);
const BASE = `http://localhost:${WEB_PORT}`;
// U1 navigation labels (aria-label of each nav button).
const SCREENS = ['Overview', 'Watershed and Reservoir', 'Hybrid Power Generation', 'Electrical Transmission', 'Water Distribution and Pumped Storage', 'Operations and Simulation', 'Central AI'];
const RUN_LABEL = process.env.RUN_LABEL ?? 'SCN-004 · Water priority';
const HOUR = Number(process.env.HOUR ?? 8); // 1-based hour on the timeline

mkdirSync(OUT, { recursive: true });
await startProxy([WEB_PORT, API_PORT], process.env.TARGET_HOST ?? 'host.docker.internal');
// SwiftShader gives Cesium a software WebGL context in a GPU-less container.
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 2300 } });
const issues = [];
let screen = 'startup';
page.on('console', m => { if (m.type() === 'error') issues.push({ screen, kind: 'console', text: m.text().slice(0, 400) }); });
page.on('pageerror', e => issues.push({ screen, kind: 'pageerror', text: String(e).slice(0, 400) }));
page.on('requestfailed', r => issues.push({ screen, kind: 'requestfailed', text: `${r.url()} ${r.failure()?.errorText}` }));
page.on('response', r => { if (r.status() >= 400) issues.push({ screen, kind: 'http', text: `${r.status()} ${r.url()}` }); });

const settle = async (ms = 2500) => { await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {}); await page.waitForTimeout(ms); };
const shots = [];
const shoot = async name => { const file = `${String(shots.length + 1).padStart(2, '0')}-${name}.png`; await page.screenshot({ path: `${OUT}/${file}` }); shots.push(file); };

try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.locator('[data-api-ready="true"]').first().waitFor({ timeout: 120_000 });
  const runSelect = page.locator('select[aria-label="Simulation run"]');
  await runSelect.locator('option').first().waitFor({ state: 'attached', timeout: 60_000 });
  const value = await runSelect.evaluate((el, label) => [...el.options].find(o => o.text.includes(label))?.value, RUN_LABEL);
  if (value) await runSelect.selectOption(value); else issues.push({ screen, kind: 'setup', text: `run "${RUN_LABEL}" not found` });
  await settle();
  // U1 timeline: the hour control is a role="slider" element (Home = hour 1, ArrowRight = next hour).
  const slider = page.locator('[role="slider"][aria-label="Simulation hour"]');
  await slider.focus();
  await slider.press('Home');
  for (let i = 1; i < HOUR; i++) await slider.press('ArrowRight');

  for (const name of SCREENS) {
    screen = name;
    await page.getByRole('button', { name, exact: true }).click();
    await settle(name === 'Overview' ? 6000 : 2500);
    if (name === 'Overview') {
      // U3: Overview opens on the 3D site block; the Cesium map is the "GIS map" stage.
      // DOM click: under SwiftShader the software-rendered site block can starve Playwright's pointer actions.
      await page.getByRole('tab', { name: 'GIS map', exact: true }).first().evaluate(el => el.click());
      await settle(6000);
      const cesium = await page.evaluate(() => ({
        canvases: document.querySelectorAll('.cesium-widget canvas').length,
        errorPanel: !!document.querySelector('.cesium-widget-errorPanel'),
      }));
      if (!cesium.canvases || cesium.errorPanel) issues.push({ screen, kind: 'cesium', text: JSON.stringify(cesium) });
    }
    if (name === 'Operations and Simulation') {
      const picker = page.locator('label:has-text("Saved comparisons") select');
      const id = await picker.evaluate(el => [...el.options].find(o => o.text.startsWith('SCN-004'))?.value).catch(() => undefined);
      if (id) { await picker.selectOption(id); await settle(4000); } else issues.push({ screen, kind: 'setup', text: 'no saved SCN-004 comparison' });
    }
    await shoot(name.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  }
  // Cross-screen selection: pick the main transformer on the single-line diagram, then view it on the map.
  screen = 'selection';
  await page.getByRole('button', { name: 'Electrical Transmission', exact: true }).click();
  await settle();
  await page.locator('svg[aria-label="Single-line diagram"] text', { hasText: 'Main transformer' }).click();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await settle(5000);
  const panel = await page.getByText('HG001-P3-TRF001').count();
  if (!panel) issues.push({ screen, kind: 'selection', text: 'asset selected on single-line diagram not shown on Overview' });
  await shoot('overview-selected-asset');

  // M6: leak run — detector alarm on the map, phase Anomalies/Inspection tabs and the Central AI assistant.
  screen = 'm6-leak';
  const leakValue = await runSelect.evaluate(el => [...el.options].find(o => o.text.includes('SCN-009 · Water priority'))?.value);
  if (!leakValue) issues.push({ screen, kind: 'setup', text: 'SCN-009 water priority run not found (prepare the demo first)' });
  else {
    await runSelect.selectOption(leakValue);
    await settle();
    await slider.focus();
    await slider.press('Home');
    for (let i = 1; i < 21; i++) await slider.press('ArrowRight');
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await settle(3000);
    // DOM click: under SwiftShader the software-rendered site block can starve Playwright's pointer actions.
      await page.getByRole('tab', { name: 'GIS map', exact: true }).first().evaluate(el => el.click());
    await settle(5000);
    // Map labels are drawn on the Cesium canvas (not DOM text); the screenshot is reviewed instead.
    await shoot('m6-overview-leak-alarm');
    await page.getByRole('button', { name: 'Water Distribution and Pumped Storage', exact: true }).first().evaluate(el => el.click());
    // Software WebGL (no GPU in the container) keeps the main thread busy for a while after a screen switch.
    await settle(15000);
    await page.getByRole('tab', { name: 'Anomalies' }).first().evaluate(el => el.click(), undefined, { timeout: 90_000 });
    await settle(3000);
    if (!(await page.getByText('Leak (district inflow above design demand)').count())) issues.push({ screen, kind: 'm6', text: 'leak alarm missing in Anomalies tab' });
    await shoot('m6-p4-anomalies');
    await page.getByRole('tab', { name: 'Inspection' }).first().evaluate(el => el.click(), undefined, { timeout: 90_000 });
    await settle(4000);
    if ((await page.locator('img[alt*="inspection of"]').count()) !== 4) issues.push({ screen, kind: 'm6', text: 'expected 4 inspection images for P4' });
    await shoot('m6-p4-inspection');
    await page.getByRole('button', { name: 'Central AI', exact: true }).first().evaluate(el => el.click(), undefined, { timeout: 90_000 });
    await page.getByRole('button', { name: 'Are we losing water anywhere?' }).click();
    await page.getByText(/(Leak alarm on|alarm: leak on) HG001-P4-MZN001/i).first().waitFor({ timeout: 30_000 }).catch(() => issues.push({ screen, kind: 'm6', text: 'assistant did not report the leak' }));
    await settle(1500);
    await shoot('m6-central-ai-leak');
  }
} catch (error) {
  issues.push({ screen, kind: 'exception', text: String(error).slice(0, 600) });
  await shoot('failure').catch(() => {});
} finally {
  await browser.close();
}

writeFileSync(`${OUT}/report.json`, JSON.stringify({ checked_at_utc: new Date().toISOString(), web_port: WEB_PORT, api_port: API_PORT, run: RUN_LABEL, hour: HOUR, screenshots: shots, issues }, null, 2));
console.log(`screenshots: ${shots.length}, issues: ${issues.length}`);
for (const i of issues) console.log(`  [${i.screen}] ${i.kind}: ${i.text}`);
process.exit(issues.length ? 1 : 0);
