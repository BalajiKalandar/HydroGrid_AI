// F5 extension for check-frontend.mjs (FE_EXTRA=/fe/check-hydraulics.mjs): hydraulic network verification on P4 for a
// normal run (pressure and pumped-main tables; since DR-001 WNTR agrees with the engine, so no energy-gap note) and
// the grid-outage run (E1: pumped delivery stops, so hour 13 needs 0 kW instead of reporting pumping power not served). Re-runs a simplified run with hydraulic verification when needed (a new simulation run; never actuates).
export default async function ({ page, settle, shoot, issues, selectRun, toHour, setStage }) {
  const fail = (stage, text) => issues.push({ stage, kind: 'f5', text });
  const verified = async stage => {
    await page.getByRole('button', { name: 'Water Distribution and Pumped Storage', exact: true }).click();
    await settle(2000);
    const rerun = page.getByRole('button', { name: /Re-run with hydraulic verification/ });
    if (await rerun.count()) await rerun.click();
    await page.getByText('hydraulics verified run').waitFor({ timeout: 180_000 }).catch(() => fail(stage, 'no hydraulics-verified run'));
  };

  setStage('hydraulics-normal');
  await selectRun('SCN-001 · Hybrid');
  await verified('hydraulics-normal');
  await toHour(15);
  const hour = page.locator('[data-hyd-hour]');
  await hour.waitFor({ timeout: 30_000 }).catch(() => fail('hydraulics-normal', 'no hydraulic hour detail'));
  if ((await page.getByRole('table', { name: 'Service zone pressures' }).locator('tbody tr').count()) !== 5) fail('hydraulics-normal', 'expected 5 demand nodes');
  if ((await page.getByRole('table', { name: 'Pumped mains' }).locator('tbody tr').count()) !== 15) fail('hydraulics-normal', 'expected 12 mains + 3 stage rows');
  if (await page.locator('[data-hyd-energy-gap]').count()) fail('hydraulics-normal', 'energy gap note shown although DR-001 engine pumping should match WNTR');
  if (!(await page.getByText('Engine pumping (dynamic lift)').count())) fail('hydraulics-normal', 'engine pumping (dynamic lift) label missing');
  await page.getByText('Hydraulic network verification').first().evaluate(el => el.scrollIntoView({ block: 'start' }));
  await settle(1500);
  await shoot('f5-hydraulics-summary');
  await hour.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await settle(1200);
  await shoot('f5-hydraulics-hour');

  setStage('hydraulics-outage');
  await selectRun('SCN-010 · Hybrid');
  await verified('hydraulics-outage');
  await toHour(13);
  await page.locator('[data-hyd-hour]').waitFor({ timeout: 30_000 }).catch(() => {});
  const totalW = Number(await page.locator('[data-hyd-total-w]').getAttribute('data-hyd-total-w').catch(() => NaN));
  if (totalW !== 0) fail('hydraulics-outage', `outage hour 13 pumping needed ${totalW} W, expected 0 (E1 stops pumped delivery)`);
  if (!(await page.locator('[data-hyd-pumping-stopped]').count())) fail('hydraulics-outage', 'outage hour 13 does not explain that pumped delivery was limited');
  if (await page.locator('[data-hyd-hour]').getByText('pumping power not served').count()) fail('hydraulics-outage', 'outage hour 13 still reports pumping power not served');
  await page.locator('[data-hyd-hour]').evaluate(el => el.scrollIntoView({ block: 'start' }));
  await settle(1200);
  await shoot('f5-hydraulics-outage');
}
