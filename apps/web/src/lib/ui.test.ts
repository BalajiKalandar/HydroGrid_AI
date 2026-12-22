// Unit tests for UI derivation logic, run with Node's built-in TypeScript stripping: `pnpm test`.
// Fixtures are real engine steps captured from the M2 intelligence service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { busMismatchW, stepSeries } from './series.ts';
import { loadingStatus, singleLineState } from './singleLine.ts';
import { baseStyle, stateStyle } from './gisStyle.ts';
import { describe, reasonsForPhase } from './reasons.ts';
import { ENTITY } from './palette.ts';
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
  assert.equal(stateStyle(feature('HG001-P4-RPL001', 'pipe', 4), pumping).color, ENTITY.pump);
  assert.match(stateStyle(feature('HG001-P4-RPL001', 'pipe', 4), pumping).label!, /Return .* m³\/s/);
  assert.equal(stateStyle(feature('HG001-P4-MZN001', 'consumer', 4), leak).alert, undefined, 'ground-truth leak is not shown without an alarm');
  assert.equal(stateStyle(feature('HG001-P4-MZN001', 'consumer', 4), leak, [{ category: 'leak', asset_code: 'HG001-P4-MZN001' }]).label, 'Leak alarm');
  assert.equal(stateStyle(feature('HG001-P3-GRD001', 'grid', 3), outage).label, 'Grid outage');
  assert.equal(stateStyle(feature('HG001-P3-TRF002', 'transformer', 3), shed).alert, true);
  assert.equal(stateStyle(feature('HG001-P3-TRF003', 'transformer', 3), shed).alert, undefined);
  assert.deepEqual(stateStyle(feature('HG001-P1-SCT001', 'catchment'), undefined), baseStyle(feature('HG001-P1-SCT001', 'catchment')));
});

test('engine reasons map to owning phases', () => {
  assert.equal(describe('pipeline_leak_active').phase, null, 'leak ground truth is never shown as an operator rule');
  assert.equal(describe('grid_outage_safe_shutdown_no_islanding').phase, 3);
  assert.equal(describe('unknown_code').text, 'unknown code');
  assert.deepEqual(reasonsForPhase(shed.reasons, 3).map(r => r.code).sort(),
    shed.reasons.filter(r => ['distribution_transformer_capacity_load_shed', 'transformer_loading_warning_at_or_above_80_percent', 'unserved_electrical_load_recorded'].includes(r)).sort());
});

test('comparison narrative is computed only from KPIs', async () => {
  const { comparisonNarrative } = await import('./comparison.ts');
  const base = { import_wh: 0, export_wh: 0, hydro_generation_wh: 0, solar_generation_wh: 0, returned_to_upper_m3: 0, in_transit_to_upper_m3: 0,
    lower_final_m3: 5e6, electrical_demand_fulfilment: 1, water_demand_fulfilment: 1, upper_spill_m3: 0, lower_spill_downstream_m3: 0,
    unserved_electricity_wh: 0, water_shortfall_m3: 0 };
  const water = { dispatch_mode: 'water_priority' as const, kpis: { ...base, net_export_wh: -325.2e6, return_pump_consumption_wh: 95.9e6,
    pumped_from_lower_m3: 550_173, recoverable_from_pumped_water_wh: 63.8e6, upper_final_m3: 60.53e6 } };
  const grid = { dispatch_mode: 'grid_priority' as const, kpis: { ...base, net_export_wh: 252.8e6, return_pump_consumption_wh: 0,
    pumped_from_lower_m3: 0, recoverable_from_pumped_water_wh: 0, upper_final_m3: 55.38e6, water_shortfall_m3: 10 } };
  const lines = comparisonNarrative([water, grid]);
  assert.match(lines[0], /^Water priority pumped 5,50,173 m³ uphill using 95\.9 MWh; .* 63\.8 MWh \(67% of the energy used\)\.$/);
  assert.ok(lines.includes('Grid priority has the strongest grid position (+252.8 MWh net), 578.0 MWh better than Water priority (−325.2 MWh).'));
  assert.ok(lines.includes('Water priority ends with 5.15 MCM more water in the upper reservoir than Grid priority.'));
  assert.ok(lines.some(l => l.startsWith('Grid priority recorded a water supply shortfall')));
  assert.match(lines.at(-1)!, /not free energy/);
  assert.deepEqual(comparisonNarrative([water]), []);
});

test('health scores follow spec bands and evidence coverage', async () => {
  const { healthAt, band } = await import('./health.ts');
  const a = (severity: string, start: number, end: number, asset_code = 'HG001-P4-MZN001') => ({ severity, start_step: start, end_step: end, asset_code, category: 'leak' }) as any;
  const scores = healthAt([a('major', 2, 5), a('minor', 0, 9)], 3, { 'HG001-P4-MZN001': { total: 3, missing: 2 }, 'HG001-P4-PMP001': { total: 3, missing: 0 } });
  assert.deepEqual(scores.map(s => [s.asset_code, s.score, s.band, s.confidence]),
    [['HG001-P4-MZN001', 50, 'degraded', 'medium'], ['HG001-P4-PMP001', 100, 'healthy', 'high']]);
  assert.equal(healthAt([a('major', 2, 5)], 7, { 'HG001-P4-MZN001': { total: 3, missing: 0 } })[0].score, 100, 'alarm no longer active');
  assert.deepEqual(healthAt([], 7), [], 'no evidence, no score');
  assert.deepEqual([band(80), band(79), band(40), band(39)], ['healthy', 'attention', 'degraded', 'critical']);
});

test('map network flows come only from engine fields, with direction', async () => {
  const { linkFlow, activity } = await import('./networkFlows.ts');
  const pcc = (s: Step) => linkFlow('HG001-P3-BUS002', 'HG001-P3-GRD001', 'electrical_connects', s)!;
  assert.ok(pcc(pumping).value < 0, 'grid import flows from the PCC into the bus (reversed link)');
  assert.equal(pcc(pumping).value, -pumping.import_w);
  assert.equal(pcc(leak).value, leak.export_w, 'export flows bus → PCC');
  const ret = linkFlow('HG001-P4-RPL001', 'HG001-P1-RES001', 'hydraulic_connects', pumping)!;
  assert.equal(ret.value, pumping.pump_flow_m3_s);
  const units = [0, 1].map(i => linkFlow(`HG001-P4-PMP00${i + 1}`, 'HG001-P4-RPL001', 'hydraulic_connects', pumping)!.value);
  assert.ok(Math.abs(units[0] + units[1] - pumping.pump_flow_m3_s) < 1e-9, 'unit pump flows add up to the pipeline flow');
  assert.equal(linkFlow('HG001-P1-PST001', 'HG001-P2-TRB001', 'hydraulic_connects', pumping)!.value, 0, 'no turbine flow while pumping');
  assert.equal(linkFlow('HG001-P1-SCT001', 'HG001-P1-RES001', 'hydraulic_connects', leak)!.aggregate, true);
  assert.equal(linkFlow('HG001-P1-MST012', 'HG001-P1-RES001', 'monitors', leak), null, 'monitoring relations are not flows');
  assert.equal(linkFlow('HG001-P3-BUS002', 'HG001-P3-GRD001', 'electrical_connects', outage)!.value, 0, 'no exchange in a grid outage');
  assert.equal(activity({ medium: 'water', value: 0, unit: 'm³/s', basis: '' }), 0);
  const a = activity({ medium: 'power', value: 6e6, unit: 'W', basis: '' });
  assert.ok(a > 0 && a <= 1);
});

test('equipment twins map assets to views and take state from the engine step', async () => {
  const t = await import('./twins.ts');
  assert.equal(t.twinKindFor('HG001-P2-TRB002'), 'hydro');
  assert.equal(t.twinKindFor('HG001-P2-FPV010'), 'solar');
  assert.equal(t.twinKindFor('HG001-P3-TRF003'), 'substation');
  assert.equal(t.twinKindFor('HG001-P4-PMP001'), 'pumping');
  assert.equal(t.twinKindFor('HG001-P4-MZN001'), undefined, 'no twin for consumer zones');
  const design = { 'HG001-P4-PMP001': { rated_power_w: 5e6 }, 'HG001-P2-FPV001': { ac_capacity_w: 8e5 } };
  const pump = t.pumpingState(pumping, design);
  assert.equal(pump.pumps[0].power_w, pumping.pump_unit_power_w[0]);
  assert.equal(pump.pumps[0].load, pumping.pump_unit_power_w[0] / 5e6, 'load is a fraction of the registry rating');
  assert.equal(pump.flow_m3_s, pumping.pump_flow_m3_s);
  const sub = t.substationState(outage);
  assert.equal(sub.gridOutage, true);
  const shedSub = t.substationState(shed);
  assert.equal(shedSub.distribution.find(d => d.code === 'HG001-P3-TRF002')!.out, true, 'transformer outage shown as out of service');
  assert.equal(t.substationState(pumping).direction, 'import');
  assert.equal(t.substationState(leak).direction, 'export');
  const solar = t.solarState(pumping, design);
  assert.equal(solar.blocks[0].ac_w, pumping.solar_block_ac_w[0]);
  assert.equal(t.loadingBand(0), 'idle');
  assert.equal(t.loadingBand(0.85), 'warning');
  assert.equal(t.loadingBand(1), 'limit');
  const hydro = t.hydroState(leak);
  assert.equal(hydro.penstock_flow_m3_s, leak.hydro_flow_m3_s);
});
