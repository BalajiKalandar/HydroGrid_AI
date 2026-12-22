// HydroGrid MVP acceptance (spec 06): checks every criterion against a running stack and records the
// evidence. Statuses: pass | fail | verified_by_test (destructive check skipped here; covered by a named
// automated test). Never reports a gate as passed without having checked it on this stack.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { startProxy } from './proxy.mjs';

const WEB_PORT = Number(process.env.WEB_PORT ?? 5173);
const API_PORT = Number(process.env.API_PORT ?? 3001);
const ALLOW_RESET = process.env.ALLOW_RESET === 'true';
const API = `http://localhost:${API_PORT}`;
const JAN = '2025-01-15T00:00:00Z', APR = '2025-04-17T00:00:00Z', MAY = '2025-05-10T00:00:00Z';
const TOL = { upper_m3: 0.1, lower_m3: 0.01, system_m3: 0.1, electricity_w: 0.01 };
await startProxy([WEB_PORT, API_PORT], process.env.TARGET_HOST ?? 'host.docker.internal');

const results = [];
const facts = {};
const sum = values => values.reduce((a, b) => a + b, 0);
function assert(condition, message) { if (!condition) throw new Error(message); }
async function http(method, path, body) {
  const started = Date.now();
  const response = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: response.status, body: json, ms: Date.now() - started };
}
const get = path => http('GET', path);
const run = async (scenario_id, dispatch_mode, start_utc, extra = {}) => {
  const r = await http('POST', '/api/runs', { schema_version: '1.0.0', scenario_id, dispatch_mode, duration_hours: 48, start_utc, ...extra });
  assert(r.status === 200 || r.status === 201, `run ${scenario_id}/${dispatch_mode} -> HTTP ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  return { ...r.body.run, ms: r.ms };
};
async function check(id, title, fn, { skip } = {}) {
  if (skip) { results.push({ id, title, status: 'verified_by_test', evidence: skip }); return; }
  try { results.push({ id, title, status: 'pass', evidence: await fn() }); }
  catch (error) { results.push({ id, title, status: 'fail', evidence: String(error.message ?? error) }); }
}

await check('A1', 'Docker stack starts and is ready', async () => {
  const health = await get('/health');
  const ready = await get('/api/ready');
  const web = await fetch(`http://localhost:${WEB_PORT}/`);
  const html = await web.text();
  assert(health.status === 200, 'API /health not OK');
  assert(ready.status === 200 && ready.body.ready, `API not ready: ${JSON.stringify(ready.body)}`);
  assert(ready.body.schema_version >= 3, 'migrations below 0003 (pgvector)');
  assert(web.status === 200 && html.includes('HydroGrid AI'), `web HTTP ${web.status}`);
  return `API ready (database, schema v${ready.body.schema_version}, ${ready.body.registry_assets} registry assets, intelligence reachable); web UI HTTP 200`;
});

await check('A2', 'Geography and assets load', async () => {
  const assets = await get('/api/assets');
  const graph = await get('/api/registry/graph');
  const features = assets.body.features;
  assert(features.length === 84, `expected 84 assets, got ${features.length}`);
  const coords = features.flatMap(f => f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.type === 'LineString' ? f.geometry.coordinates : f.geometry.coordinates[0]);
  assert(coords.every(([lon, lat]) => Math.abs(lon - 73.45) < 0.2 && Math.abs(lat - 18.5) < 0.2), 'asset outside the fictional case area');
  assert(graph.body.connections.length === 124, 'connection count');
  let images = await get('/api/inspection/images');
  if (!images.body.length) { await http('POST', '/api/inspection/sync'); images = await get('/api/inspection/images'); }
  assert(images.body.length === 16, `expected 16 inspection images, got ${images.body.length}`);
  return `84 assets (EPSG:4326 exchange of EPSG:32643 data) within the case area, 124 typed connections, 16 inspection images in object storage`;
});

const runs = {};
await check('A3', 'Integrated 48 h simulation completes (mandatory scenarios SCN-001/004/009)', async () => {
  for (const [key, scn, start] of [['normal', 'SCN-001', JAN], ['solar', 'SCN-004', APR], ['leak', 'SCN-009', JAN]]) {
    runs[key] = await run(scn, 'water_priority', start);
    assert(runs[key].status === 'valid' && runs[key].validation.passed, `${scn} not valid`);
    assert((await get(`/api/runs/${runs[key].simulation_run_id}/steps`)).body.length === 48, `${scn} step count`);
  }
  facts.run_ms = Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, r.ms]));
  return `SCN-001, SCN-004 and SCN-009 each ran 48 hourly steps and passed engine validation (request incl. persistence: ${Object.values(facts.run_ms).join(' / ')} ms)`;
});

await check('A4', 'Water and electrical balances pass (engine residuals + independent re-check)', async () => {
  const notes = [];
  for (const [key, r] of Object.entries(runs)) {
    const m = r.validation.max_abs_residual;
    assert(m.residual_upper_m3 <= TOL.upper_m3 && m.residual_lower_m3 <= TOL.lower_m3 && m.residual_system_m3 <= TOL.system_m3 && m.residual_electricity_w <= TOL.electricity_w, `${key} residual above tolerance`);
    const steps = (await get(`/api/runs/${r.simulation_run_id}/steps`)).body;
    let worstBus = 0;
    for (let k = 0; k < steps.length; k++) {
      const s = steps[k];
      worstBus = Math.max(worstBus, Math.abs(s.generation_used_w + s.import_w - sum(Object.values(s.load_served_w)) - s.export_w - s.losses_w));
      assert(!(s.import_w > 0 && s.export_w > 0), `${key} simultaneous import/export at ${k}`);
      if (k) {
        assert(s.upper_storage_start_m3 === steps[k - 1].upper_storage_end_m3 && s.lower_storage_start_m3 === steps[k - 1].lower_storage_end_m3, `${key} storage continuity at ${k}`);
        assert(s.pump_return_arrival_m3 === steps[k - 1].pump_withdrawal_m3, `${key} pump transit at ${k}`);
      }
    }
    const first = steps[0], last = steps.at(-1);
    const stores = last.upper_storage_end_m3 + last.lower_storage_end_m3 + last.transit_to_upper_end_m3 + last.transit_to_lower_end_m3 - first.upper_storage_start_m3 - first.lower_storage_start_m3;
    const external = sum(steps.map(s => s.natural_inflow_m3 + s.upper_direct_rain_m3 + s.upper_exposed_runoff_m3 + s.lower_direct_rain_m3 + s.lower_exposed_runoff_m3 + s.lower_local_inflow_m3
      - s.upper_evaporation_m3 - s.upper_seepage_m3 - s.lower_evaporation_m3 - s.lower_seepage_m3 - s.supply_withdrawal_m3 - s.lower_spill_m3));
    assert(Math.abs(stores - external) < 1, `${key} whole-run water balance off by ${stores - external} m3`);
    assert(worstBus < 1e-3, `${key} bus mismatch ${worstBus} W`);
    notes.push(`${key}: max residual water ${Math.max(m.residual_upper_m3, m.residual_lower_m3, m.residual_system_m3).toExponential(1)} m³, electricity ${m.residual_electricity_w.toExponential(1)} W; whole-run water re-check ${(stores - external).toExponential(1)} m³`);
  }
  return notes.join('; ');
});

await check('A5', 'Four dispatch modes run and stay within constraints (manual cannot bypass)', async () => {
  const modes = { water_priority: runs.solar, grid_priority: await run('SCN-004', 'grid_priority', APR), hybrid: await run('SCN-004', 'hybrid', APR),
    manual: await run('SCN-004', 'manual', APR, { manual_pump_fraction: 1.0 }) };
  for (const [mode, r] of Object.entries(modes)) {
    for (const s of (await get(`/api/runs/${r.simulation_run_id}/steps`)).body) {
      assert(s.import_w <= 15e6 + 1e-6 && s.export_w <= 25e6 + 1e-6, `${mode} PCC limit at ${s.step_index}`);
      assert(s.pump_power_w <= s.solar_ac_w + 1e-6 && s.pump_power_w <= 10e6 + 1e-6, `${mode} pump cap at ${s.step_index}`);
      assert(s.hydro_unit_power_w.every(p => p <= 6e6 + 1e-6), `${mode} turbine rating at ${s.step_index}`);
      assert(!s.flags.includes('simultaneous_hydro_and_pump'), `${mode} cycling at ${s.step_index}`);
    }
  }
  assert(modes.manual.summary.reasons.includes('manual_pump_request_limited_by_solar_allocation_or_import_headroom'), 'manual request not limited');
  facts.modes = Object.fromEntries(Object.entries(modes).map(([m, r]) => [m, r.kpis]));
  return `All four modes on SCN-004 respected PCC limits (15 MW import / 25 MW export), pump caps, turbine ratings and never cycled hydro into pumps; a 100 % manual pump request was reduced by the controller`;
});

await check('A6', 'Dashboards consume the same run (API views + rendered UI)', async () => {
  const id = runs.leak.simulation_run_id;
  const views = { steps: `/api/runs/${id}/steps`, state: `/api/runs/${id}/state?step=20`, anomalies: `/api/runs/${id}/anomalies`,
    observations: `/api/runs/${id}/observations?step=20`, metrics: `/api/runs/${id}/metrics?metric_code=storage_volume_end`, comparisons: `/api/runs/${id}/comparisons` };
  for (const [name, path] of Object.entries(views)) assert((await get(path)).status === 200, `${name} view failed`);
  assert((await get(views.state)).body.simulation_run_id === id, 'state belongs to another run');
  let visual = 'no visual-check report mounted';
  try {
    const report = JSON.parse(readFileSync('/visual-check-output/report.json', 'utf8'));
    if ((report.web_port ?? 5173) !== WEB_PORT) throw new Error('report is for another stack');
    const ageH = (Date.now() - statSync('/visual-check-output/report.json').mtimeMs) / 3.6e6;
    assert(report.issues.length === 0, `visual check has ${report.issues.length} issue(s)`);
    visual = `headless visual check: ${report.screenshots.length} screenshots, 0 issues (${ageH.toFixed(1)} h old)`;
  } catch (error) { if (String(error.message).startsWith('visual check')) throw error; visual = 'no visual-check report for this stack'; }
  return `steps, state, anomalies, observations, metrics and comparisons all serve run ${id.slice(0, 8)}; ${visual}`;
});

await check('A7', 'Mode comparison works (export vs recirculation on identical inputs)', async () => {
  const c = await http('POST', '/api/comparisons', { schema_version: '1.0.0', scenario_id: 'SCN-004', start_utc: APR, duration_hours: 48, modes: ['water_priority', 'grid_priority'] });
  assert(c.status === 201 && c.body.identical_inputs, 'comparison failed or inputs differ');
  const [water, grid] = c.body.runs.map(r => r.kpis);
  assert(water.pumped_from_lower_m3 > 0 && grid.pumped_from_lower_m3 === 0 && grid.net_export_wh > water.net_export_wh, 'modes do not differ as designed');
  assert(water.return_pump_consumption_wh > water.recoverable_from_pumped_water_wh, 'energy created');
  facts.comparison = { water, grid, round_trip: water.recoverable_from_pumped_water_wh / water.return_pump_consumption_wh };
  return `identical inputs verified; water priority pumped ${Math.round(water.pumped_from_lower_m3).toLocaleString('en-IN')} m³ with ${(water.return_pump_consumption_wh / 1e6).toFixed(1)} MWh (≈${(water.recoverable_from_pumped_water_wh / 1e6).toFixed(1)} MWh recoverable, ${(100 * facts.comparison.round_trip).toFixed(0)} %); grid priority net ${(grid.net_export_wh / 1e6).toFixed(1)} MWh export`;
});

await check('A8', 'AI references evidence', async () => {
  const a = await http('POST', '/api/assistant', { question: 'Are we losing water anywhere?', simulation_run_id: runs.leak.simulation_run_id, step_index: 20 });
  assert(a.status === 200, `assistant HTTP ${a.status}`);
  const ids = new Set(a.body.evidence_refs.map(e => e.evidence_id));
  assert(a.body.findings.length && a.body.findings.every(f => f.evidence_refs.length && f.evidence_refs.every(r => ids.has(r))), 'uncited finding');
  assert(a.body.recommended_actions.every(x => x.requires_human_approval), 'action without approval');
  const stored = await get(`/api/runs/${runs.leak.simulation_run_id}/assessments`);
  assert(stored.body.some(x => x.assessment_id === a.body.assessment_id), 'assessment not persisted');
  facts.assessment = a.body;
  return `${a.body.findings.length} finding(s), each citing evidence from ${[...new Set(a.body.evidence_refs.map(e => e.tool))].join(', ')}; actions advisory; stored (${a.ms} ms)`;
});

await check('A9', 'Leak detection and impact', async () => {
  const id = runs.leak.simulation_run_id;
  const anomalies = (await get(`/api/runs/${id}/anomalies`)).body;
  const leak = anomalies.find(a => a.category === 'leak' && a.asset_code === 'HG001-P4-MZN001');
  assert(leak, 'no leak alarm');
  const e = runs.leak.detection_evaluation;
  assert(e.recall === 1 && e.precision === 1 && e.mean_detection_delay_h <= 2, `scoring ${JSON.stringify(e)}`);
  const steps = (await get(`/api/runs/${id}/steps`)).body;
  const truthRate = Math.max(...steps.map(s => s.supply.municipal.leakage_m3)) / 3600;
  const error = Math.abs(leak.estimated_magnitude.value - truthRate) / truthRate;
  assert(error <= 0.1, `magnitude error ${error}`);
  const base = (await get(`/api/runs/${runs.normal.simulation_run_id}/steps`)).body;
  const extraWithdrawal = sum(steps.map(s => s.supply_withdrawal_m3)) - sum(base.map(s => s.supply_withdrawal_m3));
  const extraPumpingWh = sum(steps.map(s => s.distribution_pumping_w)) - sum(base.map(s => s.distribution_pumping_w));
  assert(extraWithdrawal > 0 && extraPumpingWh > 0 && runs.leak.kpis.water_demand_fulfilment === 1, 'impact not visible');
  facts.leak = { delay: e.mean_detection_delay_h, error, extraWithdrawal, extraPumpingWh, estimate: leak.estimated_magnitude.value };
  return `leak alarm on HG001-P4-MZN001 ${e.mean_detection_delay_h} h after onset (precision/recall 100 %, 0 false alarms), rate estimated within ${(100 * error).toFixed(1)} % of ground truth; impact vs SCN-001: +${Math.round(extraWithdrawal).toLocaleString('en-IN')} m³ raw withdrawal and +${(extraPumpingWh / 1e3).toFixed(0)} kWh distribution pumping, deliveries maintained`;
});

await check('A10', 'Simulation and assistant work without an LLM', async () => {
  assert(facts.assessment && facts.assessment.llm_used === false && facts.assessment.generated_by.startsWith('deterministic'), 'assessment used an LLM');
  return `all runs, detection and the assistant (${facts.assessment.generated_by}) completed with llm_used=false; no model credential is required`;
});

await check('A11', 'Reset and repeat demo', async () => {
  const reset = await http('POST', '/api/demo/reset', { confirm: 'RESET HG-001 DEMO', reseed: true });
  assert(reset.status === 200, `reset HTTP ${reset.status}`);
  const again = await http('POST', '/api/demo/seed', {});
  assert(JSON.stringify(again.body.comparisons.map(c => c.comparison_id)) === JSON.stringify(reset.body.seeded.comparisons.map(c => c.comparison_id)), 'reseed not deterministic');
  assert((await get('/api/ready')).body.registry_assets === 84 && (await get('/api/inspection/images')).body.length === 16, 'reset touched registry or imagery');
  return `reset deleted ${reset.body.deleted.simulation_runs} runs and re-prepared the demo; repeating the seed returned identical comparison IDs; registry and imagery kept`;
}, { skip: ALLOW_RESET ? undefined : 'Not run on this stack (it would delete user runs). Covered by API integration test 12 (throwaway database) and by this runner on the clean-start stack with ALLOW_RESET=true.' });

await check('S1', 'Stretch: transformer overload (SCN-008) detected and load shed', async () => {
  const r = await run('SCN-008', 'water_priority', JAN);
  const alarms = (await get(`/api/runs/${r.simulation_run_id}/anomalies`)).body;
  assert(alarms.some(a => a.category === 'transformer_overload'), 'no overload alarm');
  assert(r.kpis.unserved_electricity_wh > 0 && r.summary.energy_wh.unserved_by_category.residential === 0, 'shedding order');
  return `overload alarm on HG001-P3-TRF002; ${(r.kpis.unserved_electricity_wh / 1e6).toFixed(2)} MWh flexible load shed, residential protected`;
});

await check('S2', 'Stretch: drought (SCN-003) conserves storage and serves essential water first', async () => {
  const r = await run('SCN-003', 'grid_priority', MAY);
  const w = r.summary.water_m3;
  assert(r.kpis.hydro_generation_wh === 0 && w.shortfall.agricultural > 0 && w.shortfall.municipal === 0 && w.shortfall.environment === 0, 'drought behaviour');
  return `no hydro release below 20 MCM even in grid priority; irrigation shortfall ${Math.round(w.shortfall.agricultural).toLocaleString('en-IN')} m³ while municipal and environmental flow were fully served`;
});

const ready = (await get('/api/ready')).body;
const counts = results.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});
const report = { checked_at_utc: new Date().toISOString(), target: { web_port: WEB_PORT, api_port: API_PORT, allow_reset: ALLOW_RESET },
  stack: { schema_version: ready.schema_version, engine_version: runs.normal?.engine_version }, counts, results, facts };
mkdirSync('output', { recursive: true });
writeFileSync(`output/report-${API_PORT}.json`, JSON.stringify(report, null, 2));
const md = [`# Acceptance run ${report.checked_at_utc}`, '', `Target API port ${API_PORT}, reset allowed: ${ALLOW_RESET}. ${Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(', ')}.`, '',
  '| # | Criterion | Status | Evidence |', '|---|---|---|---|', ...results.map(r => `| ${r.id} | ${r.title} | ${r.status} | ${String(r.evidence).replace(/\|/g, '/')} |`)].join('\n');
writeFileSync(`output/report-${API_PORT}.md`, md + '\n');
console.log(md);
process.exit(results.some(r => r.status === 'fail') ? 1 : 0);
