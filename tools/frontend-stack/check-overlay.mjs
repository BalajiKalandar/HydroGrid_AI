// GIS verification overlay extension for check-frontend.mjs (FE_EXTRA=/fe/check-overlay.mjs). Creates (or reuses: run
// IDs are deterministic) one AC-verified and one hydraulic-verified simulation run through the API, selects each by ID
// on Overview, switches the map overlay on and checks the chip, legend and disabled options. Never actuates.
const API = `http://localhost:${process.env.API_PORT ?? 23001}`;

async function ensureRun(body) {
  const r = await fetch(`${API}/api/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ schema_version: '1.0.0', duration_hours: 48, start_utc: '2025-01-15T00:00:00Z', ...body }) });
  if (!r.ok) throw new Error(`run request failed: ${r.status} ${await r.text()}`);
  return (await r.json()).run.simulation_run_id;
}

export default async function ({ page, settle, shoot, issues, toHour, setStage }) {
  const fail = (stage, text) => issues.push({ stage, kind: 'overlay', text });
  const select = async id => {
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    const runSelect = page.locator('select[aria-label="Simulation run"]');
    await page.waitForFunction(v => [...document.querySelectorAll('select[aria-label="Simulation run"] option')].some(o => o.value === v), id, { timeout: 60_000 });
    await runSelect.selectOption(id);
    await settle(2500);
  };
  const overlay = async (label, stage) => {
    if (!(await page.getByRole('radio', { name: label }).count())) await page.getByRole('button', { name: 'Layers', exact: true }).click();
    const radio = page.getByRole('radio', { name: label });
    if (await radio.isDisabled()) { fail(stage, `overlay option "${label}" disabled on a verified run`); return; }
    await radio.check();
    await settle(2000);
  };

  setStage('overlay-ac');
  const acRun = await ensureRun({ scenario_id: 'SCN-008', dispatch_mode: 'water_priority', ac_load_flow: true });
  const hydRun = await ensureRun({ scenario_id: 'SCN-001', dispatch_mode: 'hybrid', hydraulic_network: true });
  // The run list is fetched once per page load: reload so the runs created above are listed.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('[data-api-ready="true"]').first().waitFor({ timeout: 120_000 });
  await select(acRun);
  await toHour(10);
  await page.locator('.cesium-widget canvas').first().waitFor({ timeout: 120_000 });
  await overlay('AC loading + voltage', 'overlay-ac');
  if (!(await page.locator('[data-overlay="ac"]').count())) fail('overlay-ac', 'AC overlay chip missing');
  if (!(await page.locator('[data-overlay-legend]').count())) fail('overlay-ac', 'overlay legend missing');
  if (!(await page.getByRole('radio', { name: 'Hydraulic pressure + lift' }).isDisabled())) fail('overlay-ac', 'hydraulic option should be disabled on an AC-only run');
  await settle(1500);
  await shoot('overlay-ac');

  setStage('overlay-hydraulic');
  await select(hydRun);
  await toHour(15);
  // The selected mode is kept across runs; on a run without AC results the AC option must be unavailable.
  if (!(await page.getByRole('radio', { name: 'AC loading + voltage' }).isDisabled())) fail('overlay-hydraulic', 'AC option should be disabled on a hydraulic-only run');
  await overlay('Hydraulic pressure + lift', 'overlay-hydraulic');
  if (!(await page.locator('[data-overlay="hydraulic"]').count())) fail('overlay-hydraulic', 'hydraulic overlay chip missing');
  await settle(1500);
  await shoot('overlay-hydraulic');

  await overlay('Off', 'overlay-off');
  if (await page.locator('[data-overlay]').count()) fail('overlay-off', 'overlay chip still shown when off');
}
