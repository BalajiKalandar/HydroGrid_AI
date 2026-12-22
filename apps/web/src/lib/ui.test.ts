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
  // SCN-008 takes TRF003 out (scenario config since DR-001); the remaining unit runs at its limit.
  assert.deepEqual(t.distribution.map(d => d.available), [true, false]);
  assert.equal(t.distribution[0].status, 'overload');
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
  assert.equal(stateStyle(feature('HG001-P3-TRF003', 'transformer', 3), shed).alert, true);
  assert.equal(stateStyle(feature('HG001-P3-TRF002', 'transformer', 3), shed).alert, undefined);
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
  assert.equal(shedSub.distribution.find(d => d.code === 'HG001-P3-TRF003')!.out, true, 'transformer outage shown as out of service');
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

// ---- F4: backend intelligence views (fixtures are real B2/B3 API responses from the isolated stack)
import { AC_BRANCHES, AC_BUSES, AC_LIMITS, acOf, acSeries, loadingBand, voltageBand } from './acflow.ts';
import { forecastSeries, rankCandidates, type Candidate, type Forecast } from './forecast.ts';
import { authorship } from './assistant.ts';
const intel = JSON.parse(readFileSync(new URL('./fixtures/intelligence.json', import.meta.url), 'utf8'));

test('AC view takes limits and element names from the engine configuration and reads the step ac record', () => {
  assert.deepEqual(AC_LIMITS, { voltageMinPu: 0.95, voltageMaxPu: 1.05, loadingWarning: 0.8, loadingLimit: 1 });
  const ac = acOf(intel.ac_noon as Step)!;
  // Every bus and branch the engine reports has a row in the view, and vice versa.
  assert.deepEqual(AC_BUSES.map(b => b.id).sort(), Object.keys(ac.bus_voltage_pu).sort());
  assert.deepEqual(AC_BRANCHES.filter(b => b.kind === 'line').map(b => b.id).sort(), Object.keys(ac.line_loading_fraction).sort());
  assert.deepEqual(AC_BRANCHES.filter(b => b.kind === 'transformer').map(b => b.id).sort(), Object.keys(ac.transformer_loading_fraction).sort());
  assert.equal(AC_BUSES.find(b => b.id === 'BUS001')?.assetCode, 'HG001-P3-BUS001');
  assert.equal(voltageBand(0.95), 'ok'); assert.equal(voltageBand(0.9499), 'violation'); assert.equal(voltageBand(1.0501), 'violation');
  assert.equal(voltageBand(undefined), 'off');
  assert.equal(loadingBand(0.79), 'ok'); assert.equal(loadingBand(0.8), 'warning'); assert.equal(loadingBand(1.0001), 'violation');
  // De-energised hours are gaps, never zero volts.
  const outage = { ...intel.ac_night, ac: { ...intel.ac_night.ac, status: 'de_energised_grid_outage', min_voltage_pu: null, max_voltage_pu: null, bus_voltage_pu: {} } };
  const s = acSeries([intel.ac_noon, outage] as Step[]);
  assert.equal(s.minV[0], ac.min_voltage_pu); assert.equal(s.minV[1], null);
  assert.ok(Math.abs(s.acLossesMw[0] - ac.losses_w / 1e6) < 1e-12);
  // AC and simplified PCC values are related exactly by the engine's reported delta.
  const simplified = intel.ac_noon.import_w - intel.ac_noon.export_w;
  assert.ok(Math.abs(ac.pcc_active_w - simplified - ac.delta_vs_simplified.pcc_active_w) < 1e-3);
});

test('forecast ranking reproduces the engine choice, shares tied ranks and lists rejected modes last', () => {
  const f = intel.forecast as Forecast;
  const ranked = rankCandidates(f.candidates);
  assert.equal(ranked[0].dispatch_mode, f.recommendation.dispatch_mode);
  const grid = ranked.find(c => c.dispatch_mode === 'grid_priority')!, hybrid = ranked.find(c => c.dispatch_mode === 'hybrid')!;
  assert.equal(grid.rank, hybrid.rank); assert.ok(grid.tied && hybrid.tied);
  assert.equal(ranked.find(c => c.dispatch_mode === 'water_priority')!.rank, 3);
  const rejected: Candidate = { ...f.candidates[0], dispatch_mode: 'manual', feasible: false, rejection_reason: 'engineering_validation_failed', ranking_key: null, validation: null };
  const withRejected = rankCandidates([rejected, ...f.candidates]);
  assert.equal(withRejected.at(-1)!.dispatch_mode, 'manual'); assert.equal(withRejected.at(-1)!.rank, null);
  const s = forecastSeries(f);
  assert.equal(s.labels.length, 24);
  assert.ok(Math.abs(s.upperMcm[0] - f.points[0].upper_storage_m3 / 1e6) < 1e-12);
});

test('assistant answers say whether rules, an LLM, or a fallback produced them', () => {
  const base = { generated_by: 'deterministic_rules_v1', provenance: 'calculated' as const, limitations: ['Deterministic evidence assessment.'] };
  assert.equal(authorship({ ...base, llm_used: false }).label, 'deterministic rules');
  assert.equal(authorship({ ...base, llm_used: false, limitations: [...base.limitations, 'LLM unavailable or output rejected; deterministic evidence assessment returned.'] }).label, 'rules · LLM fallback');
  assert.equal(authorship({ generated_by: 'langgraph_evidence_v1', provenance: 'ai_derived', limitations: ['x'], llm_used: true }).label, 'LLM explanation');
});

// ---- F5: hydraulic network verification (fixtures are real B3b API steps after DR-001: SCN-001 hybrid, SCN-010 outage,
// SCN-009 leak; hydraulics-pre-dr001.json keeps the older shape to test the deprecated-alias fallback)
import { HYD_LIMITS, HYD_MAINS, HYD_ZONES, SURROGATE, assetCodeOf, deltaVsEngine, enginePumping, enginePumpingW, hydOf, hydSeries, pressureBand, stagePower, velocityBand } from './hydraulics.ts';
import { linkFlow } from './networkFlows.ts';
import { PLANT_11KV } from './singleLine.ts';
import { rerunRequest } from './rerun.ts';
const hyd = JSON.parse(readFileSync(new URL('./fixtures/hydraulics.json', import.meta.url), 'utf8'));
const hydLegacy = JSON.parse(readFileSync(new URL('./fixtures/hydraulics-pre-dr001.json', import.meta.url), 'utf8'));

test('hydraulic view covers every engine element, groups mains into stages and sums to the engine total', () => {
  assert.deepEqual(HYD_LIMITS, { pressureMinM: 15, pressureMaxM: 40, velocityWarningMs: 2 });
  assert.deepEqual(SURROGATE, { headM: 30, efficiency: 0.75 });
  const h = hydOf(hyd.hyd_normal as Step)!;
  assert.deepEqual(HYD_MAINS.map(m => m.id).sort(), Object.keys(h.transmission).sort());
  assert.deepEqual(HYD_ZONES.map(z => z.id).sort(), Object.keys(h.service).sort());
  assert.deepEqual(HYD_MAINS.filter(m => m.stage === 'raw').map(m => m.id), ['WTP001_IN', 'ITP001_IN']);
  assert.equal(HYD_MAINS.filter(m => m.stage === 'irrigation').length, 5);
  assert.equal(HYD_MAINS.filter(m => m.stage === 'treated').length, 5);
  assert.equal(assetCodeOf('WTP001_IN'), 'HG001-P4-WTP001'); assert.equal(assetCodeOf('MZN004'), 'HG001-P4-MZN004');
  const stages = stagePower(h);
  assert.ok(Math.abs(stages.raw + stages.treated + stages.irrigation - h.pumping_power_w) < 1e-6, 'stages sum to the engine total');
  assert.ok(Math.abs(h.pumping_power_w - enginePumpingW(h) - deltaVsEngine(h).pumping_power_w) < 1e-6);
  // DR-001: the engine computes pumping from the dynamic lift, so WNTR agrees within a few watts.
  assert.ok(Math.abs(deltaVsEngine(h).pumping_power_w) < 10);
  // Older runs only carry the deprecated simplified_* names; the view falls back to them.
  const old = hydOf(hydLegacy.hyd_normal as Step)!;
  assert.equal(enginePumpingW(old), old.simplified_pumping_power_w);
  assert.equal(deltaVsEngine(old), old.delta_vs_simplified);
  assert.equal(pressureBand(15), 'ok'); assert.equal(pressureBand(14.9), 'violation'); assert.equal(pressureBand(40.1), 'violation');
  assert.equal(pressureBand(10, { requested_m3_s: 0, delivered_m3_s: 0, leak_m3_s: 0, pressure_m: 10 }), 'idle');
  assert.equal(velocityBand(2), 'ok'); assert.equal(velocityBand(2.01), 'warning');
  const s = hydSeries([hyd.hyd_normal, { step_index: 1 }] as Step[]);
  assert.equal(s.minPressure[0], h.min_service_pressure_m); assert.equal(s.minPressure[1], null);
});

test('hydraulic fixtures carry the outage and leak cases the view must show', () => {
  // E1: with no served power the engine stops pumped delivery, so WNTR sees no flow instead of unserved pumping.
  const outage = hydOf(hyd.hyd_outage as Step)!;
  assert.deepEqual(outage.violations, []);
  assert.equal(outage.pumping_power_w, 0);
  assert.ok((hyd.hyd_outage.reasons as string[]).includes('water_delivery_limited_by_pumping_power'));
  const leak = hydOf(hyd.hyd_leak as Step)!;
  assert.ok(Object.values(leak.service).some(v => v.leak_m3_s > 0));
});

test('re-run with verification keeps the original request and existing flags', () => {
  const run = { scenario_id: 'SCN-009', dispatch_mode: 'manual', duration_hours: 24, start_utc: '2025-01-15T00:00:00Z', manual_pump_fraction: 0.4,
    request: { ac_load_flow: true } } as unknown as Parameters<typeof rerunRequest>[0];
  assert.deepEqual(rerunRequest(run, 'hydraulic_network'), { schema_version: '1.0.0', scenario_id: 'SCN-009', dispatch_mode: 'manual', duration_hours: 24,
    start_utc: '2025-01-15T00:00:00Z', manual_pump_fraction: 0.4, ac_load_flow: true, hydraulic_network: true });
});

test('DR-001 pumping loads are on the plant 11 kV bus and in the network flows', () => {
  const summary = { engine_pumping_wh: 1, simplified_pumping_wh: 2 } as Parameters<typeof enginePumping>[0];
  assert.equal(enginePumping(summary).label, 'Engine pumping (dynamic lift)');
  for (const step of [pumping, shed, leak]) {
    const served = (k: string) => step.load_served_w[k] ?? 0;
    assert.ok(served('water_distribution_pumping') > 0 && served('irrigation_pumping') > 0);
    assert.ok(Math.abs((step.water_distribution_pumping_w ?? 0) + (step.irrigation_pumping_w ?? 0) - step.distribution_pumping_w) < 1);
    const local11 = PLANT_11KV.reduce((a, k) => a + served(k), 0);
    const fdr3 = linkFlow('HG001-P3-BUS001', 'HG001-P3-FDR003', 'electrical_connects', step)!;
    assert.ok(Math.abs(fdr3.value - served('water_infrastructure') - served('water_distribution_pumping') - served('irrigation_pumping')) < 1e-6);
    const trf1 = linkFlow('HG001-P3-BUS001', 'HG001-P3-TRF001', 'electrical_connects', step)!;
    assert.ok(Math.abs(trf1.value - (step.generation_used_w - local11)) < 1e-6, 'pumping loads stay on BUS001, not exported via TRF001');
  }
});

// ---- GIS verification overlay (AC and hydraulic results mapped onto registry assets and links)
import { acOverlay, hydraulicOverlay, linkKey, linkMark, overlayFor } from './verificationOverlay.ts';
import type { AcStep } from './acflow.ts';

test('AC overlay marks buses, transformers and lines by band and maps lines onto registry links', () => {
  const ac = intel.ac_noon.ac as AcStep;
  const o = acOverlay(ac);
  assert.deepEqual([...o.assets.keys()].sort(), ['HG001-P3-BUS001', 'HG001-P3-BUS002', 'HG001-P3-GRD001', 'HG001-P3-TRF001', 'HG001-P3-TRF002', 'HG001-P3-TRF003']);
  assert.equal(o.assets.get('HG001-P3-TRF002')!.band, 'ok');
  assert.match(o.assets.get('HG001-P3-TRF002')!.label, /TRF002 41 %/);
  // Lines are keyed by registry codes; the internal TRF00x_HV terminal maps to the transformer asset.
  assert.equal(linkMark(o, 'HG001-P3-BUS002', 'HG001-P3-GRD001')!.label, `BUS002-GRD001 ${(ac.line_loading_fraction['BUS002-GRD001'] * 100).toFixed(0)} %`);
  assert.ok(linkMark(o, 'HG001-P3-BUS002', 'HG001-P3-TRF003'));
  // TRF001 has no line of its own: its registry links carry the transformer loading.
  assert.equal(linkMark(o, 'HG001-P3-BUS001', 'HG001-P3-TRF001'), o.assets.get('HG001-P3-TRF001'));
  assert.equal(linkMark(o, 'HG001-P3-FDR003', 'HG001-P4-WTP001'), undefined, 'feeders are not in the AC model');
  // Overloads and de-energised hours.
  const hot = acOverlay({ ...ac, transformer_loading_fraction: { ...ac.transformer_loading_fraction, TRF002: 0.85, TRF003: 1.04 } });
  assert.equal(hot.assets.get('HG001-P3-TRF002')!.band, 'warning');
  assert.match(hot.assets.get('HG001-P3-TRF003')!.label, /104 % · VIOLATION/);
  const out = acOverlay({ ...ac, transformers_out_of_service: ['TRF003'] });
  assert.equal(out.assets.get('HG001-P3-TRF003')!.band, 'none');
  const dark = acOverlay({ ...ac, status: 'de_energised_grid_outage' });
  assert.ok([...dark.assets.values()].every(m => m.band === 'none'));
  assert.match(dark.note, /de-energised/);
});

test('hydraulic overlay marks zone pressures and pumped mains on their registry links', () => {
  const o = hydraulicOverlay(hydOf(hyd.hyd_normal as Step)!);
  assert.equal(o.assets.get('HG001-P4-MZN001')!.band, 'ok');
  assert.match(o.assets.get('HG001-P4-MZN001')!.label, /^MZN001 \d+\.\d m$/);
  assert.match(o.assets.get('HG001-P4-AZN001')!.label, /^AZN001 lift \d+ m · \d+ kW$/);
  for (const [source, target] of [['HG001-P1-RES002', 'HG001-P4-WTP001'], ['HG001-P4-WTP001', 'HG001-P4-SRV003'], ['HG001-P4-ITP001', 'HG001-P4-SRV005'], ['HG001-P1-RES002', 'HG001-P4-AZN005']]) {
    assert.ok(linkMark(o, source, target), `${source} → ${target} has a main`);
  }
  assert.equal(o.links.size, HYD_MAINS.length);
  assert.equal(linkKey('b', 'a'), linkKey('a', 'b'));
  // Outage hour: nothing flows, so mains are not banded as ok.
  const outage = hydraulicOverlay(hydOf(hyd.hyd_outage as Step)!);
  assert.ok([...outage.links.values()].every(m => m.band === 'none' && /no flow/.test(m.label)));
  // A reported violation on a zone wins over its pressure band.
  const h = hydOf(hyd.hyd_normal as Step)!;
  const bad = hydraulicOverlay({ ...h, violations: [{ element: 'MZN002', kind: 'underpressure', value: 12, limit: 15 }] });
  assert.equal(bad.assets.get('HG001-P4-MZN002')!.band, 'violation');
  assert.equal(overlayFor('ac', hyd.hyd_normal as Step), undefined, 'no AC result on a hydraulic-only run');
  assert.equal(overlayFor('off', hyd.hyd_normal as Step), undefined);
});
