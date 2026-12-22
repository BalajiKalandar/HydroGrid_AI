"""M2 integrated engine: physics references, independent balance re-checks, modes, faults and boundaries."""
import copy
import math
from functools import lru_cache
import pytest
from fastapi.testclient import TestClient
from app.config import load_case, read_config
from app.contracts import MetricRecord
from app.main import app
from app.phases.energy.generation import hydro_dispatch, hydro_unit_power_w, solar_output
from app.phases.grid.network import profile_w
from app.phases.water.network import pump_dispatch, pump_power_w
from app.registry import registry
from app.simulation import run_simulation, SimulationValidationError
from app.simulation.mapping import SOLVER_MAPPING, metric_records
from app.simulation.settings import Scenario, scenarios, dispatch_settings
from app.simulation.validation import validate_step

CASE = load_case()
RHO, G, DT = CASE['water_density_kg_m3'], CASE['gravity_m_s2'], CASE['step_seconds']
MODES = ['water_priority', 'grid_priority', 'hybrid', 'manual']
JAN, APR = '2025-01-15T00:00:00Z', '2025-04-17T00:00:00Z'


def request(scenario_id, mode, start=None, hours=48, fraction=None):
    start = start or scenarios()[scenario_id].default_start_utc
    if mode == 'manual' and fraction is None:
        fraction = 0.5
    return dict(schema_version='1.0.0', scenario_id=scenario_id, dispatch_mode=mode, duration_hours=hours,
                start_utc=start, manual_pump_fraction=fraction)


@lru_cache(maxsize=None)
def run(scenario_id, mode, start=None, hours=48, fraction=None):
    return run_simulation(request(scenario_id, mode, start, hours, fraction))


def custom(base_id, start, **initial):
    data = scenarios()[base_id].model_dump()
    data.update(default_start_utc=start, initial_state=initial)
    return Scenario.model_validate(data)


# ---------------------------------------------------------------- physics references

def test_nominal_pumping_generation_and_roundtrip():
    p, h = CASE['pump'], CASE['hydro']
    pump_wh_per_m3 = pump_power_w(15.67, 50, p, RHO, G) / 15.67 / 3600
    turbine_wh_per_m3 = 2 * hydro_unit_power_w(15, 2, 50, h, RHO, G) / 30 / 3600
    assert pump_wh_per_m3 == pytest.approx(177.2, abs=0.1)      # MWh/MCM
    assert turbine_wh_per_m3 == pytest.approx(113.0, abs=0.1)
    assert turbine_wh_per_m3 / pump_wh_per_m3 == pytest.approx(0.638, abs=0.002)  # no energy creation


def test_hydro_power_capped_by_flow_and_head_envelope():
    h = CASE['hydro']
    full = hydro_dispatch(math.inf, 50, [0, 1], 1e9, DT, h, RHO, G)
    assert len(full['units_running']) == 2
    assert full['power_w'] / 2 == pytest.approx(h['rated_power_w_per_unit'], rel=1e-6)
    assert h['min_flow_m3_s_per_unit'] <= full['unit_flow_m3_s'] < h['max_flow_m3_s_per_unit']
    small = hydro_dispatch(1e6, 50, [0, 1], 1e9, DT, h, RHO, G)
    assert small['units_running'] == [0] and small['unit_flow_m3_s'] == h['min_flow_m3_s_per_unit']
    low = hydro_dispatch(5e6, 25, [0, 1], 1e9, DT, h, RHO, G)
    assert low['power_w'] == 0 and 'net_head_outside_turbine_envelope' in low['reasons']
    starved = hydro_dispatch(5e6, 50, [0, 1], 1000, DT, h, RHO, G)
    assert starved['power_w'] == 0


def test_pump_limits_and_head_envelope():
    p = CASE['pump']
    both = pump_dispatch(10e6, 50, [0, 1], 1e9, DT, p, RHO, G)
    assert both['power_w'] == pytest.approx(10e6, rel=1e-6) and both['flow_m3_s'] <= 20
    one = pump_dispatch(10e6, 50, [1], 1e9, DT, p, RHO, G)
    assert one['power_w'] <= 5e6 + 1e-6 and one['units_running'] == [1]
    assert pump_dispatch(5e6, 25, [0, 1], 1e9, DT, p, RHO, G)['reasons'] == ['pump_head_outside_envelope']
    limited = pump_dispatch(10e6, 50, [0, 1], 3600 * 2, DT, p, RHO, G)
    assert limited['flow_m3_s'] == pytest.approx(2.0)


def test_solar_night_zero_and_ac_clipping():
    s, loss = CASE['solar'], CASE['provisional']['solar_nonthermal_loss_fraction']
    assert solar_output(0, 25, 1, s, 10, loss)['ac_w'] == 0
    bright = solar_output(1200, 25, 1, s, 10, loss)
    assert bright['ac_w'] == pytest.approx(s['ac_capacity_w']) and bright['clipped_w'] > 0
    assert solar_output(800, 25, 1, s, 5, loss)['ac_w'] == pytest.approx(solar_output(800, 25, 1, s, 10, loss)['ac_w'] / 2)


def test_demand_profiles_mean_peak_nonnegative():
    categories = read_config('config/demand.json')['categories']
    peaks = dispatch_settings()['demand_peak_hour_ist']
    for name, cat in categories.items():
        values = [profile_w(cat, h, peaks[name]) for h in range(24)]
        assert sum(values) / 24 == pytest.approx(cat['average_w'])
        assert max(values) == pytest.approx(cat['peak_w'])
        assert min(values) >= 0


# ---------------------------------------------------------------- independent balance re-checks

@pytest.mark.parametrize('scenario_id', ['SCN-001', 'SCN-004'])
@pytest.mark.parametrize('mode', MODES)
def test_48h_balances_continuity_and_ratings(scenario_id, mode):
    r = run(scenario_id, mode)
    steps = r['steps']
    assert r['status'] == 'valid' and len(steps) == 48 and r['validation']['passed']
    for prev, s in zip([None] + steps[:-1], steps):
        if prev is None:
            assert s['pump_return_arrival_m3'] == 0 and s['lower_arrival_m3'] == 0
        else:  # stores and transit carry exactly to the next step
            assert s['upper_storage_start_m3'] == prev['upper_storage_end_m3']
            assert s['lower_storage_start_m3'] == prev['lower_storage_end_m3']
            assert s['pump_return_arrival_m3'] == prev['pump_withdrawal_m3']
            assert s['lower_arrival_m3'] == pytest.approx(prev['turbine_release_m3'] + prev['upper_spill_m3'], abs=1e-9)
        served = sum(s['load_served_w'].values())
        assert s['generation_used_w'] + s['import_w'] == pytest.approx(served + s['export_w'] + s['losses_w'], abs=1e-3)
        assert s['generation_used_w'] == pytest.approx(s['solar_ac_w'] + s['hydro_power_w'] - s['curtailed_solar_w'] - s['curtailed_hydro_w'], abs=1e-3)
        assert not (s['import_w'] > 0 and s['export_w'] > 0)
        if s['hydro_power_w'] > 0:
            expected = RHO * G * s['hydro_flow_m3_s'] * s['hydro_net_head_m'] * CASE['hydro']['turbine_efficiency'] * CASE['hydro']['generator_efficiency']
            assert s['hydro_power_w'] == pytest.approx(expected, rel=1e-9)
        if s['pump_power_w'] > 0:
            assert s['pump_power_w'] == pytest.approx(pump_power_w(s['pump_flow_m3_s'], s['gross_head_m'], CASE['pump'], RHO, G), rel=1e-9)
        assert s['pump_power_w'] <= s['solar_ac_w'] + 1e-6
        if s['poa_w_m2'] == 0:
            assert s['solar_ac_w'] == 0 and s['pump_power_w'] == 0
    # Whole-run water balance including stores in transit.
    first, last = steps[0], steps[-1]
    start = first['upper_storage_start_m3'] + first['lower_storage_start_m3']
    end = last['upper_storage_end_m3'] + last['lower_storage_end_m3'] + last['transit_to_upper_end_m3'] + last['transit_to_lower_end_m3']
    inflow = sum(s['natural_inflow_m3'] + s['upper_direct_rain_m3'] + s['upper_exposed_runoff_m3'] + s['lower_direct_rain_m3']
                 + s['lower_exposed_runoff_m3'] + s['lower_local_inflow_m3'] for s in steps)
    outflow = sum(s['upper_evaporation_m3'] + s['upper_seepage_m3'] + s['lower_evaporation_m3'] + s['lower_seepage_m3']
                  + s['supply_withdrawal_m3'] + s['lower_spill_m3'] for s in steps)
    assert end - start == pytest.approx(inflow - outflow, abs=1.0)
    assert not r['summary']['flags']


def test_modes_share_forcing_and_initial_state_and_differ_in_allocation():
    runs = {m: run('SCN-004', m) for m in MODES}
    reference = runs['water_priority']
    for r in runs.values():
        assert r['initial_state'] == reference['initial_state']
        for a, b in zip(r['steps'], reference['steps']):
            assert (a['natural_inflow_m3'], a['rainfall_mm'], a['poa_w_m2']) == (b['natural_inflow_m3'], b['rainfall_mm'], b['poa_w_m2'])
    water, grid = runs['water_priority']['summary'], runs['grid_priority']['summary']
    assert water['energy_wh']['hydro_generation'] == 0 and water['water_m3']['pumped_from_lower'] > 0
    assert grid['water_m3']['pumped_from_lower'] == 0 and grid['energy_wh']['net_export'] > 0
    assert water['storage_m3']['upper_final'] > grid['storage_m3']['upper_final']
    # Recirculation consumes more energy than the pumped water can return.
    assert water['energy_wh']['return_pump_consumption'] > water['energy_wh']['recoverable_from_pumped_water_estimate']


def test_no_numerical_unserved_load_when_import_covers_deficit():
    for mode in MODES:
        for scenario_id in ['SCN-001', 'SCN-004', 'SCN-009']:
            r = run(scenario_id, mode)
            assert r['summary']['energy_wh']['unserved_total'] == 0, (scenario_id, mode)
            assert all(v == 0 for s in r['steps'] for v in s['load_unserved_w'].values())


def test_reproducible_and_identified_runs():
    a = run_simulation(request('SCN-001', 'hybrid'))
    b = run_simulation(request('SCN-001', 'hybrid'))
    assert a == b
    assert a['simulation_run_id'] != run('SCN-001', 'water_priority')['simulation_run_id']


def test_manual_request_cannot_bypass_limits():
    r = run('SCN-004', 'manual', fraction=1.0)
    for s in r['steps']:
        assert s['pump_power_w'] <= min(s['solar_ac_w'], 10e6) + 1e-6
        assert s['import_w'] <= CASE['grid']['import_limit_w'] + 1e-6
    assert 'manual_pump_request_limited_by_solar_allocation_or_import_headroom' in r['summary']['reasons']
    assert not r['summary']['flags']


# ---------------------------------------------------------------- scenarios and faults

def test_all_scenarios_validate_in_all_modes():
    for scenario_id in scenarios():
        for mode in MODES:
            assert run(scenario_id, mode)['validation']['passed']


def test_flood_forces_release_blocks_pumping_and_records_spill():
    hydro = set()
    for mode in MODES:
        r = run('SCN-002', mode)
        hydro.add(round(r['summary']['energy_wh']['hydro_generation']))
        assert r['summary']['water_m3']['pumped_from_lower'] == 0
        assert 'upper_controlled_release_at_or_above_normal_max' in r['summary']['reasons']
        assert r['summary']['water_m3']['lower_spill_downstream'] > 0
        assert 'lower_overflow_to_downstream_sink' in r['summary']['reasons']
    assert len(hydro) == 1  # safety release overrides every mode


def test_drought_conserves_upper_and_serves_essential_water_only():
    r = run('SCN-003', 'grid_priority')
    w = r['summary']['water_m3']
    assert r['summary']['energy_wh']['hydro_generation'] == 0
    assert w['shortfall']['agricultural'] > 0 and w['shortfall']['municipal'] == 0 and w['shortfall']['environment'] == 0
    assert w['pumped_from_lower'] == 0
    assert 'lower_low_essential_supply_only' in r['summary']['reasons']


def test_turbine_and_pump_faults():
    t = run('SCN-006', 'grid_priority')
    for s in t['steps'][6:30]:
        assert s['hydro_unit_status'][0] == 'faulted' and s['hydro_power_w'] <= 6e6 + 1e-6
    assert t['summary']['energy_wh']['hydro_generation'] < run('SCN-001', 'grid_priority')['summary']['energy_wh']['hydro_generation']
    p = run('SCN-007', 'water_priority')
    assert all(s['pump_unit_status'][0] == 'faulted' and s['pump_power_w'] <= 5e6 + 1e-6 for s in p['steps'])
    assert p['summary']['water_m3']['pumped_from_lower'] < run('SCN-004', 'water_priority')['summary']['water_m3']['pumped_from_lower']


def test_grid_outage_safe_shutdown():
    r = run('SCN-010', 'water_priority')
    for s in r['steps'][12:16]:
        assert s['generation_used_w'] == 0 and s['import_w'] == 0 and s['export_w'] == 0
        assert s['pump_power_w'] == 0 and s['turbine_release_m3'] == 0
        assert sum(s['load_served_w'].values()) == 0
        assert 'grid_outage_safe_shutdown_no_islanding' in s['reasons']
    assert r['summary']['energy_wh']['unserved_total'] > 0


def test_transformer_overload_sheds_flexible_load_first():
    r = run('SCN-008', 'water_priority')
    shed = [s for s in r['steps'] if s['transformer_unserved_w'] > 0]
    assert shed and all(s['distribution_transformer_loading_fraction'] == pytest.approx(1.0) for s in shed)
    assert r['summary']['energy_wh']['unserved_by_category']['residential'] == 0
    assert 'transformer_loading_warning_at_or_above_80_percent' in r['summary']['reasons']


def test_leak_increases_withdrawal_and_is_accounted():
    leak, base = run('SCN-009', 'water_priority'), run('SCN-001', 'water_priority')
    rate = 0.02
    assert leak['summary']['water_m3']['leakage'] == pytest.approx(rate * 3600 * 36)
    for k, (a, b) in enumerate(zip(leak['steps'], base['steps'])):
        extra = a['supply_withdrawal_m3'] - b['supply_withdrawal_m3']
        expected = rate * DT / CASE['water']['treatment_recovery_fraction'] if k >= 12 else 0.0
        assert extra == pytest.approx(expected, abs=1e-6)
        assert a['supply']['municipal']['delivered_m3'] == pytest.approx(b['supply']['municipal']['delivered_m3'])
    assert leak['summary']['energy_wh']['distribution_pumping'] > base['summary']['energy_wh']['distribution_pumping']


# ---------------------------------------------------------------- full / empty boundaries

def test_upper_full_spills_to_lower_via_transit():
    sc = custom('SCN-002', '2025-07-12T02:00:00Z', upper_storage_m3=99_950_000, lower_storage_m3=5_000_000)
    r = run_simulation(request('SCN-002', 'water_priority', hours=12), scenario=sc)
    steps = r['steps']
    assert any(s['upper_spill_m3'] > 0 for s in steps)
    for prev, s in zip(steps, steps[1:]):
        assert s['lower_arrival_m3'] == pytest.approx(prev['turbine_release_m3'] + prev['upper_spill_m3'])
    assert all(s['upper_storage_end_m3'] <= CASE['upper']['full_storage_m3'] + 1e-6 for s in steps)


def test_upper_at_minimum_releases_no_water():
    sc = custom('SCN-001', JAN, upper_storage_m3=CASE['upper']['min_storage_m3'])
    r = run_simulation(request('SCN-001', 'grid_priority', hours=24), scenario=sc)
    assert all(s['turbine_release_m3'] == 0 for s in r['steps'])
    assert r['summary']['energy_wh']['unserved_total'] == 0  # import covers load within its limit


def test_lower_empty_records_shortfall_and_never_withdraws_below_minimum():
    sc = custom('SCN-001', JAN, lower_storage_m3=CASE['lower']['min_storage_m3'])
    r = run_simulation(request('SCN-001', 'water_priority', hours=24), scenario=sc)
    w = r['summary']['water_m3']
    assert w['pumped_from_lower'] == 0
    assert w['shortfall']['agricultural'] > 0 and w['shortfall']['environment'] > 0
    for s in r['steps']:
        assert s['supply_withdrawal_m3'] + s['pump_withdrawal_m3'] <= max(0.0, s['lower_storage_start_m3'] + s['lower_arrival_m3'] - CASE['lower']['min_storage_m3']) + 1e-6


def test_lower_full_overflows_explicitly():
    sc = custom('SCN-001', JAN, lower_storage_m3=9_990_000)
    r = run_simulation(request('SCN-001', 'grid_priority', hours=24), scenario=sc)
    assert r['summary']['water_m3']['lower_spill_downstream'] > 0
    assert 'lower_high_discretionary_release_restricted' in r['summary']['reasons']
    assert all(s['lower_storage_end_m3'] <= CASE['lower']['full_storage_m3'] + 1e-6 for s in r['steps'])


# ---------------------------------------------------------------- validation, mapping, API

def test_validation_rejects_tampered_steps():
    s = copy.deepcopy(run('SCN-001', 'water_priority')['steps'][10])
    for change in [{'residual_upper_m3': 1.0}, {'residual_electricity_w': 1.0}, {'import_w': 1.0, 'export_w': 1.0},
                   {'lower_storage_end_m3': 11e6}]:
        with pytest.raises(SimulationValidationError):
            validate_step({**s, **change}, CASE, s['upper_storage_start_m3'], s['lower_storage_start_m3'])


def test_run_window_and_request_bounds():
    with pytest.raises(ValueError):
        run_simulation(request('SCN-001', 'hybrid', start='2025-12-31T12:00:00Z'))
    with pytest.raises(ValueError):
        run_simulation(request('SCN-001', 'hybrid', start='2025-01-15T00:30:00Z'))


def test_solver_mapping_and_metric_records():
    assets = {a['asset_code']: a for a in registry()[0]}
    # Unit slots 3-4 (T2) exist only in registries of plants with that many units; HG-001 has two of each.
    extra = {f'{k}_{i}' for k in ('turbine', 'generator', 'return_pump') for i in (3, 4)}
    assert all(SOLVER_MAPPING[e] not in assets for e in extra)
    for element, code in SOLVER_MAPPING.items():
        if element in extra:
            continue
        assert code in assets and not assets[code]['design_parameters'].get('aggregation_only')
    records = metric_records(run('SCN-009', 'water_priority'))
    assert len(records) == 48 * 24  # 2 storages, 2 generators, 2 pumps, 10 FPV blocks, PCC, pipeline, outlet, 4 zones, leakage
    for record in records:
        MetricRecord.model_validate(record)


def test_api_runs_scenarios_and_rejects_invalid_requests():
    client = TestClient(app)
    listed = client.get('/simulation/scenarios').json()
    assert [s['scenario_id'] for s in listed] == [f'SCN-{i:03}' for i in range(1, 11)]
    ok = client.post('/simulation/runs?include_metrics=true', json=request('SCN-004', 'water_priority', hours=24))
    assert ok.status_code == 200
    body = ok.json()
    assert body['status'] == 'valid' and len(body['steps']) == 24 and body['metric_records']
    assert client.post('/simulation/runs', json={**request('SCN-001', 'manual'), 'manual_pump_fraction': None}).status_code == 422
    assert client.post('/simulation/runs', json=request('SCN-001', 'hybrid', start='2025-12-31T12:00:00Z')).status_code == 422
    reg = client.get('/registry').json()
    manifest = read_config('assets/registry-manifest.json')
    assert reg['identity_sha256'] == manifest['identity_sha256'] and len(reg['assets']) == manifest['counts']['assets']
