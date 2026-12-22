import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventLabel, eventProblems, newEvent, withType } from './customEvents.ts';

test('a default event is valid and changing type resets target and parameters', () => {
  const e = newEvent();
  assert.deepEqual(eventProblems([e], 48), []);
  const leak = withType(e, 'pipeline_leak');
  assert.equal(leak.target_asset_code, 'HG001-P4-MZN001');
  assert.equal(leak.parameters.leak_m3_s, 0.02);
  assert.equal(leak.start_offset_h, e.start_offset_h);
  assert.match(eventLabel(leak), /Pipeline leak 0.02 m³\/s · MZN001 · hour 13–16/);
});

test('problems mirror the engine rules', () => {
  const e = newEvent('grid_outage');
  assert.equal(eventProblems([{ ...e, start_offset_h: 48 }], 48).length, 1);
  assert.equal(eventProblems([{ ...e, duration_h: 0 }], 48).length, 1);
  assert.equal(eventProblems([{ ...e, target_asset_code: 'HG001-P4-PMP001' }], 48).length, 1);
  assert.equal(eventProblems([{ ...newEvent('pipeline_leak'), parameters: { leak_m3_s: 0.5 } }], 48).length, 1);
  assert.equal(eventProblems([e, { ...e, start_offset_h: 14 }], 48).length, 1);  // overlaps the first
  assert.deepEqual(eventProblems([e, { ...e, start_offset_h: 16 }], 48), []);   // back to back is fine
  assert.equal(eventProblems([e], 48, [{ ...e, start_offset_h: 13, duration_h: 1 }]).length, 1);
  assert.equal(eventProblems(Array.from({ length: 7 }, (_, i) => ({ ...e, start_offset_h: i * 5 })), 48).length, 1);
});
