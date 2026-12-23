// F4 extension for check-frontend.mjs (FE_EXTRA=/fe/check-intelligence.mjs): AC load-flow verification on P3
// (re-running a simplified-only run with verification when needed), the 24 h look-ahead on Operations, and the
// assistant's authorship badge on Central AI. Creates at most one AC-verified simulation run; never actuates.
export default async function ({ page, settle, shoot, issues, selectRun, toHour, setStage }) {
  const fail = (stage, text) => issues.push({ stage, kind: 'f4', text });

  setStage('ac-verification');
  await selectRun('SCN-004 · Grid priority');
  await page.getByRole('button', { name: 'Electrical Transmission', exact: true }).click();
  await settle(2000);
  const rerun = page.getByRole('button', { name: /Re-run with AC verification/ });
  if (await rerun.count()) {
    await rerun.click();
    await page.getByText('AC verified run').waitFor({ timeout: 120_000 }).catch(() => fail('ac-verification', 'AC re-run did not produce a verified run'));
  }
  await toHour(13);
  const hour = page.locator('[data-ac-hour]');
  await hour.waitFor({ timeout: 30_000 }).catch(() => fail('ac-verification', 'no AC hour detail'));
  if ((await page.getByRole('table', { name: 'Bus voltages' }).locator('tbody tr').count()) !== 7) fail('ac-verification', 'expected 7 bus rows');
  if ((await page.getByRole('table', { name: 'Branch loading' }).locator('tbody tr').count()) !== 6) fail('ac-verification', 'expected 6 branch rows');
  await page.getByText('AC load-flow verification').first().evaluate(el => el.scrollIntoView({ block: 'start' }));
  await settle(1500);
  await shoot('f4-ac-verification');
  await hour.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await settle(1500);
  await shoot('f4-ac-hour-detail');

  setStage('forecast');
  await page.getByRole('button', { name: 'Operations and Simulation', exact: true }).click();
  await settle(1500);
  await toHour(10);
  if (!(await page.getByText(/needs 24 completed hours/).count())) fail('forecast', 'no insufficient-history guidance before hour 24');
  await toHour(31);
  await page.getByRole('button', { name: /Forecast next 24 h/ }).click();
  const ranking = page.getByRole('table', { name: 'Forecast mode ranking' });
  await ranking.waitFor({ timeout: 60_000 }).catch(() => fail('forecast', 'no ranking table'));
  if ((await ranking.locator('tbody tr').count()) < 3) fail('forecast', 'fewer than 3 candidate modes');
  if (!(await page.getByText('Engine-ranked mode').count())) fail('forecast', 'no recommendation banner');
  await page.getByText('24-hour look-ahead').scrollIntoViewIfNeeded();
  await settle(2500);
  await shoot('f4-forecast');

  setStage('assistant');
  await page.getByRole('button', { name: 'Central AI', exact: true }).click();
  await settle(1500);
  await page.getByRole('button', { name: 'Forecast the next 24 hours', exact: true }).click();
  await page.getByText(/Findings \(/).waitFor({ timeout: 60_000 }).catch(() => fail('assistant', 'no assessment rendered'));
  const badge = page.getByText(/^(deterministic rules|LLM explanation|rules · LLM fallback)$/);
  if (!(await badge.count())) fail('assistant', 'no authorship badge');
  if (!(await page.getByText('get_forecast', { exact: true }).count())) fail('assistant', 'get_forecast tool not shown');
  await settle(800);
  await shoot('f4-assistant');
}
