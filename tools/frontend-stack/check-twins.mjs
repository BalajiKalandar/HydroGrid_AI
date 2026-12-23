// F3 extension for check-frontend.mjs (FE_EXTRA=/fe/check-twins.mjs): visits the four equipment twins,
// requires a WebGL canvas in each, clicks a component-free reset, and opens the twin modal from the Overview.
export default async function ({ page, settle, shoot, issues, selectRun, toHour, setStage }) {
  const screens = [['Watershed and Reservoir', 'hydro', 'twin-p1-hydro'], ['Hybrid Power Generation', 'hydro', 'twin-p2-hydro'], ['Electrical Transmission', 'substation', 'twin-p3-substation'], ['Water Distribution and Pumped Storage', 'pumping', 'twin-p4-pumping']];
  await selectRun('SCN-004 · Water priority');
  await toHour(8);
  for (const [button, kind, name] of screens) {
    setStage(name);
    await page.getByRole('button', { name: button, exact: true }).click();
    const twin = page.locator(`[data-twin="${kind}"]`);
    await twin.waitFor({ timeout: 60_000 }).catch(() => issues.push({ stage: name, kind: 'twin', text: `no ${kind} twin container` }));
    await settle(4000);
    if (!(await twin.locator('canvas').count())) issues.push({ stage: name, kind: 'twin', text: `no WebGL canvas in ${kind} twin` });
    await twin.scrollIntoViewIfNeeded();
    await settle(800);
    await shoot(name);
  }
  setStage('twin-p2-solar');
  await page.getByRole('button', { name: 'Hybrid Power Generation', exact: true }).click();
  await settle(1500);
  await page.getByRole('group', { name: 'Twin view' }).getByRole('button', { name: 'Floating solar plant' }).click();
  await settle(4000);
  const solar = page.locator('[data-twin="solar"]');
  if (!(await solar.locator('canvas').count())) issues.push({ stage: 'twin-p2-solar', kind: 'twin', text: 'no solar twin canvas' });
  await solar.scrollIntoViewIfNeeded();
  await shoot('twin-p2-solar');
  // Leak run: P4 pumping twin plus alarm on the Overview asset panel and the twin modal for a pump.
  setStage('twin-modal');
  await page.getByRole('button', { name: 'Electrical Transmission', exact: true }).click();
  await settle(1500);
  await page.locator('svg[aria-label="Single-line diagram"] text', { hasText: 'P1 return pump' }).click();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await settle(3000);
  await page.getByRole('button', { name: /Open 3D twin/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ timeout: 30_000 }).catch(() => issues.push({ stage: 'twin-modal', kind: 'twin', text: 'twin modal did not open' }));
  await settle(4500);
  if (!(await dialog.locator('canvas').count())) issues.push({ stage: 'twin-modal', kind: 'twin', text: 'no canvas in twin modal' });
  if (!(await dialog.getByText('Telemetry (simulated sensors)').count())) issues.push({ stage: 'twin-modal', kind: 'twin', text: 'telemetry panel missing' });
  await shoot('twin-modal-pump');
  await page.getByRole('button', { name: 'Close 3D twin' }).click();
}
