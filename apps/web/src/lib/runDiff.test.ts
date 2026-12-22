import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDiff } from './runDiff.ts';

const base = { scenario_id: 'SCN-001', scenario_name: 'Normal operation', dispatch_mode: 'hybrid' as const, manual_pump_fraction: null,
  start_utc: '2025-01-15T00:00:00Z', duration_hours: 48, custom_events: 0 };

test('identical runs share the window and have no differences', () => {
  assert.deepEqual(runDiff(base, base), { sameWindow: true, differences: [] });
});

test('what-if and mode differences are listed; a different window is flagged', () => {
  const r = runDiff(base, { ...base, scenario_name: 'Normal operation + 2 custom events', custom_events: 2, dispatch_mode: 'grid_priority' });
  assert.equal(r.sameWindow, true);
  assert.equal(r.differences.length, 2);
  assert.match(r.differences.join(';'), /what-if events 0 → 2/);
  const w = runDiff(base, { ...base, scenario_id: 'SCN-004', start_utc: '2025-04-15T00:00:00Z' });
  assert.equal(w.sameWindow, false);
  assert.deepEqual(w.differences, ['scenario SCN-001 → SCN-004', 'start time']);
});
