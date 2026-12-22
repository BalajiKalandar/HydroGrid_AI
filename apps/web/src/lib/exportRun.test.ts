import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { flatten, kpisCsv, stepsCsv, toCsv } from './exportRun.ts';

const run = { simulation_run_id: 'r1', scenario_id: 'SCN-009', dispatch_mode: 'hybrid', start_utc: '2025-06-01T00:00:00Z', kpis: { import_wh: 5 } };

describe('run export', () => {
  it('flattens one level, joins scalar arrays and drops hidden ground truth', () => {
    assert.deepEqual(flatten({ step_index: 0, load_served_w: { municipal: 2 }, reasons: ['a', 'b'], active_events: [{ x: 1 }], ac: { v: 1 } }),
      { step_index: 0, 'load_served_w.municipal': 2, reasons: 'a;b' });
  });
  it('quotes commas and neutralises formula-like text', () => {
    const csv = toCsv([{ a: 'x,y', b: '=SUM(A1)' }]);
    assert.equal(csv, 'a,b\r\n"x,y",\'=SUM(A1)\r\n');
  });
  it('labels exports as synthetic', () => {
    assert.match(stepsCsv(run, [{ step_index: 0 }]), /^# HydroGrid AI - HG-001 fictional synthetic case/);
    assert.ok(kpisCsv(run).includes('import_wh,5'));
  });
});
