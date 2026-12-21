// Unit tests for UI derivation logic, run with Node's built-in TypeScript stripping: `pnpm test`.
// Fixtures are real engine steps captured from the M2 intelligence service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { busMismatchW, stepSeries } from './series.ts';
import { loadingStatus, singleLineState } from './singleLine.ts';
import { baseStyle, stateStyle } from './gisStyle.ts';
import { describe, reasonsForPhase } from './reasons.ts';
import { istLabel, mcm, mw, pct, signedMwh } from './format.ts';
import type { AssetFeature, Step } from './types.ts';

const fixtures: Record<string, Step> = JSON.parse(readFileSync(new URL('./fixtures/steps.json', import.meta.url), 'utf8'));
const { pumping_midday: pumping, transformer_shed: shed, grid_outage: outage, leak_export: leak } = fixtures;
const feature = (asset_code: string, asset_type: string, phase_id = 1): AssetFeature => ({
  type: 'Feature', id: asset_code, geometry: { type: 'Point', coordinates: [73.45, 18.5] },
  properties: { asset_id: asset_code, asset_code, phase_id, asset_type, name: asset_code, elevation_m: 0, design_parameters: {}, criticality: 'medium', provenance: 'synthetic_generated' },
});

test('IST display and engineering units', () => {
  assert.equal(istLabel('2025-01-15T00:00:00Z'), '15 Jan, 05:30 IST');
  assert.equal(mw(5_250_000), '5.25 MW');
  assert.equal(mcm(60_410_000), '60.41 MCM');
  assert.equal(pct(0.638), '63.8%');
  assert.equal(signedMwh(-325_200_000), '−325.2 MWh');
});

test('series convert SI to display units and the bus balances', () => {
  const s = stepSeries([pumping, shed]);
  assert.equal(s.labels.length, 2);
  assert.equal(s.upperMcm[0], pumping.upper_storage_end_m3 / 1e6);
  assert.equal(s.pumpMw[0], pumping.pump_power_w / 1e6);
  assert.ok(s.unservedMw[1] > 0);
  for (const step of Object.values(fixtures)) assert.ok(Math.abs(busMismatchW(step)) < 1e-3);
});

test('single-line state reflects pumping, transformer outage and grid outage', () => {
  const p = singleLineState(pumping);
  assert.equal(p.pcc.direction, 'import');
  assert.ok(p.pumps.some(u => u.status === 'normal' && u.power_w > 0));
  const t = singleLineState(shed);
  assert.deepEqual(t.distribution.map(d => d.available), [false, true]);
  assert.equal(t.distribution[1].status, 'overload');
  assert.ok(t.consumers.some(c => c.status === 'overload'));
  const g = singleLineState(outage);
  assert.equal(g.gridOutage, true);
  assert.equal(g.pcc.status, 'fault');
  assert.ok(g.generators.every(u => u.power_w === 0));
  assert.equal(loadingStatus(0.85), 'warning');
  assert.equal(loadingStatus(0.5, false), 'fault');
});

test('GIS overlay styles follow run state', () => {
  assert.equal(stateStyle(feature('HG001-P4-RPL001', 'pipe', 4), pumping).color, '#ea580c');
  assert.match(stateStyle(feature('HG001-P4-RPL001', 'pipe', 4), pumping).label!, /Return .* m³\/s/);
  assert.equal(stateStyle(feature('HG001-P4-MZN001', 'consumer', 4), leak).alert, true);
  assert.equal(stateStyle(feature('HG001-P3-GRD001', 'grid', 3), outage).label, 'Grid outage');
  assert.equal(stateStyle(feature('HG001-P3-TRF002', 'transformer', 3), shed).alert, true);
  assert.equal(stateStyle(feature('HG001-P3-TRF003', 'transformer', 3), shed).alert, undefined);
  assert.deepEqual(stateStyle(feature('HG001-P1-SCT001', 'catchment'), undefined), baseStyle(feature('HG001-P1-SCT001', 'catchment')));
});

test('engine reasons map to owning phases', () => {
  assert.equal(describe('pipeline_leak_active').phase, 4);
  assert.equal(describe('grid_outage_safe_shutdown_no_islanding').phase, 3);
  assert.equal(describe('unknown_code').text, 'unknown code');
  assert.deepEqual(reasonsForPhase(shed.reasons, 3).map(r => r.code).sort(),
    shed.reasons.filter(r => ['distribution_transformer_capacity_load_shed', 'transformer_loading_warning_at_or_above_80_percent', 'unserved_electrical_load_recorded'].includes(r)).sort());
});
