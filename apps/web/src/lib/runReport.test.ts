import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { esc, formatKpi, reportHtml } from './runReport.ts';

const run = { simulation_run_id: 'r1', scenario_id: 'SCN-009', scenario_name: 'Leak <b>', dispatch_mode: 'hybrid', start_utc: 's', end_utc: 'e',
  duration_hours: 72, engine_version: 'v', kpis: { import_wh: 2e6, water_demand_fulfilment: 1, upper_final_m3: 1.2e8 }, limitations: ['Synthetic.'],
  validation: { passed: true, max_abs_residual: { residual_system_m3: 2e-8 } }, detection_evaluation: { precision: 1, recall: 1, false_positive_detections: 0, missed_events: 0 } };

describe('run report', () => {
  it('formats KPIs by SI suffix', () => {
    assert.equal(formatKpi('import_wh', 2e6), '2 MWh');
    assert.equal(formatKpi('water_demand_fulfilment', 1), '100 %');
    assert.equal(formatKpi('upper_final_m3', 1.2e8), '120 Mm³');
  });
  it('escapes text, labels data as synthetic and lists alarms', () => {
    assert.equal(esc('<a href="x">'), '&lt;a href=&quot;x&quot;&gt;');
    const html = reportHtml(run, [{ category: 'leak', asset_code: 'HG001-P4-MZN001', severity: 'critical', detected_utc: 't' }], 'now');
    assert.ok(html.includes('Synthetic, simulated data') && html.includes('Leak &lt;b&gt;') && !html.includes('Leak <b>'));
    assert.ok(html.includes('HG001-P4-MZN001') && html.includes('passed'));
  });
});
