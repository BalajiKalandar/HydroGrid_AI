"""B3: opt-in AC load-flow verification (pandapower) of the committed simplified dispatch.

Checks: default runs unchanged; the AC solve never alters the dispatch ledger; independent balance
re-checks from engine fields; constraint reporting (voltage, branch loading, PCC limits); transformer
and grid outages; non-convergence rejects the run with no fallback; provisional config validation.
"""
import copy
import sys
from functools import lru_cache
import pytest

pytest.importorskip('pandapower')  # installed in the Docker image via the "power" extra

from fastapi.testclient import TestClient
from app.config import load_case, read_config
from app.main import app
from app.phases.grid import acflow
from app.simulation import run_simulation, SimulationValidationError
from app.simulation import engine
from app.simulation.settings import scenarios

CASE = load_case()
GRID = CASE['grid']
NETWORK = read_config('config/electrical_network.json')
AC_REASONS = {'ac_constraint_violation_reported', 'ac_branch_loading_warning_at_or_above_80_percent'}


def request(scenario_id='SCN-001', mode='hybrid', hours=24, ac=True, start=None):
    return dict(schema_version='1.0.0', scenario_id=scenario_id, dispatch_mode=mode, duration_hours=hours,
                start_utc=start or scenarios()[scenario_id].default_start_utc, ac_load_flow=ac)


@lru_cache(maxsize=None)
def run(scenario_id='SCN-001', mode='hybrid', hours=24, ac=True):
    return run_simulation(request(scenario_id, mode, hours, ac))


def without_ac(step):
    s = {k: v for k, v in step.items() if k != 'ac'}
    s['reasons'] = [r for r in s['reasons'] if r not in AC_REASONS]
    return s


def network(**changes):
    cfg = copy.deepcopy(NETWORK)
    for path, value in changes.items():
        node = cfg
        *head, last = path.split('.')
        for key in head:
            node = node[int(key)] if key.isdigit() else node[key]
        node[int(last) if last.isdigit() else last] = value
    return acflow.AcNetwork(cfg, GRID)


def solve(net, served=None, hydro=0.0, solar=0.0, **kw):
    args = dict(served_w=served or {'residential': 2e6, 'industrial': 2e6, 'station_auxiliary': 3e5}, hydro_w=hydro,
                solar_w=solar, grid_outage=False, transformers_out=set(), import_limit_w=GRID['import_limit_w'],
                export_limit_w=GRID['export_limit_w'], simplified_import_w=0.0, simplified_export_w=0.0,
                simplified_losses_w=0.0)
    args.update(kw)
    return net.solve(**args)


def test_default_run_has_no_ac_output_and_is_opt_in():
    r = run(ac=False)
    assert r['request']['ac_load_flow'] is False
    assert all('ac' not in s for s in r['steps'])
    assert 'electrical_ac' not in r['summary'] and 'electrical_ac_verification' not in r['solvers']
    assert r['limitations'] == engine.LIMITATIONS


def test_ac_verification_never_changes_the_committed_dispatch():
    off, on = run(ac=False), run(ac=True)
    assert [without_ac(s) for s in on['steps']] == [without_ac(s) for s in off['steps']]
    assert on['final_state'] == off['final_state']
    assert {k: v for k, v in on['summary'].items() if k not in ('electrical_ac', 'reasons')} == \
           {k: v for k, v in off['summary'].items() if k != 'reasons'}
    assert on['simulation_run_id'] != off['simulation_run_id']  # different request, different identity
    assert on['solvers']['electrical'] == 'simplified_active_power_balance_fallback'  # ledger label unchanged
    assert on['solvers']['electrical_ac_verification'].startswith(acflow.SOLVER)
    assert on['limitations'][-len(engine.AC_LIMITATIONS):] == engine.AC_LIMITATIONS


def test_ac_balances_close_independently_from_engine_fields():
    r = run()
    tol = NETWORK['solver']['active_residual_tolerance_w']
    for s in r['steps']:
        a = s['ac']
        assert a['status'] == 'solved'
        assert abs(a['residual_active_w']) <= tol and abs(a['residual_reactive_var']) <= NETWORK['solver']['reactive_residual_tolerance_var']
        gen = s['hydro_power_w'] - s['curtailed_hydro_w'] + s['solar_ac_w'] - s['curtailed_solar_w']
        load = sum(s['load_served_w'].values())
        # Re-derived from the engine record, not from the solver's own residual.
        assert a['pcc_active_w'] == pytest.approx(load + a['losses_w'] - gen, abs=1.0)
        assert a['losses_w'] > 0 and not (a['import_w'] > 0 and a['export_w'] > 0)
        assert a['delta_vs_simplified']['losses_w'] == pytest.approx(a['losses_w'] - s['losses_w'])
        assert a['delta_vs_simplified']['pcc_active_w'] == pytest.approx(a['pcc_active_w'] - (s['import_w'] - s['export_w']))


def test_nominal_scenario_is_within_provisional_limits_and_summarised():
    r = run(hours=48)
    a = r['summary']['electrical_ac']
    assert a['steps_solved'] == 48 and a['steps_de_energised'] == 0 and a['steps_with_violations'] == 0
    assert GRID['voltage_min_pu'] <= a['min_voltage_pu'] <= a['max_voltage_pu'] <= GRID['voltage_max_pu']
    assert a['max_transformer_loading_fraction'] < GRID['loading_warning_fraction']
    assert a['ac_losses_wh'] == pytest.approx(sum(s['ac']['losses_w'] for s in r['steps']))
    assert a['simplified_losses_wh'] == pytest.approx(r['summary']['energy_wh']['network_losses'])
    assert set(r['steps'][0]['ac']['bus_voltage_pu']) == {'GRD001', 'BUS002', 'BUS001', 'DIST1_LV', 'DIST2_LV', 'TRF002_HV', 'TRF003_HV'}
    assert r['steps'][0]['ac']['bus_voltage_pu']['GRD001'] == pytest.approx(NETWORK['slack']['vm_pu'])


def test_ac_run_is_deterministic():
    assert run_simulation(request()) == run_simulation(request())


def test_transformer_outage_closes_tie_and_reports_overload_without_redispatch():
    r, off = run('SCN-008'), run('SCN-008', ac=False)
    event = scenarios()['SCN-008'].physical_events[0]
    assert event.event_type == 'transformer_outage' and event.target_asset_code == 'HG001-P3-TRF003'
    for s in r['steps']:
        a = s['ac']
        assert a['transformers_out_of_service'] == ['TRF003'] and a['tie_closed'] is True
        assert 'TRF003' not in a['transformer_loading_fraction']
    overloaded = [s for s in r['steps'] if any(v['kind'] == 'transformer_overload' for v in s['ac']['violations'])]
    assert overloaded, 'single remaining transformer exceeds 100% in AC at the active-power capacity limit'
    for s in overloaded:
        v = next(v for v in s['ac']['violations'] if v['kind'] == 'transformer_overload')
        assert v['element'] == 'TRF002' and v['value'] > 1.0 and v['limit'] == GRID['loading_limit_fraction']
        assert 'ac_constraint_violation_reported' in s['reasons']
    assert r['status'] == 'valid' and r['summary']['electrical_ac']['violation_counts']['transformer_overload'] == len(overloaded)
    assert [without_ac(s) for s in r['steps']] == [without_ac(s) for s in off['steps']]


def test_grid_outage_steps_are_de_energised_not_islanded():
    r = run('SCN-010')
    ev = scenarios()['SCN-010'].physical_events[0]
    outage = set(range(ev.start_offset_h, ev.start_offset_h + ev.duration_h))
    for s in r['steps']:
        a = s['ac']
        if s['step_index'] in outage:
            assert a['status'] == 'de_energised_grid_outage'
            assert a['pcc_active_w'] == 0 and a['bus_voltage_pu'] == {} and a['violations'] == []
        else:
            assert a['status'] == 'solved'
    assert r['summary']['electrical_ac']['steps_de_energised'] == len(outage)


@pytest.mark.parametrize('scenario_id', ['SCN-006', 'SCN-007'])
def test_unit_trips_solve_for_all_fixed_modes(scenario_id):
    for mode in ('water_priority', 'grid_priority', 'hybrid'):
        a = run(scenario_id, mode)['summary']['electrical_ac']
        assert a['steps_solved'] == 24 and a['max_abs_residual_active_w'] <= NETWORK['solver']['active_residual_tolerance_w']


def test_non_convergence_rejects_the_run_without_fallback(monkeypatch):
    original = engine.read_config

    def patched(name='case.json'):
        cfg = original(name)
        if name == 'config/electrical_network.json':
            cfg = copy.deepcopy(cfg)
            cfg['solver']['max_iteration'] = 1
        return cfg
    monkeypatch.setattr(engine, 'read_config', patched)
    with pytest.raises(SimulationValidationError) as error:
        run_simulation(request(hours=2))
    assert error.value.details['reason'] == 'ac_load_flow_not_converged' and error.value.details['step_index'] == 0


def test_voltage_loading_and_pcc_limit_violations_are_reported():
    over = solve(network(**{'slack.vm_pu': 1.07}))
    assert {v['kind'] for v in over['violations']} == {'overvoltage'}
    line = solve(network(**{'lines.0.max_i_ka': 0.05}))
    assert any(v['kind'] == 'line_overload' and v['element'] == 'BUS002-GRD001' for v in line['violations'])
    warn = solve(network(**{'lines.0.max_i_ka': 0.09}))
    assert any(w['kind'] == 'line_loading_warning' for w in warn['warnings']) and not warn['violations']
    imp = solve(network(), import_limit_w=1e6)
    assert [v['kind'] for v in imp['violations']] == ['import_limit'] and imp['import_w'] > 1e6
    exp = solve(network(), hydro=12e6, export_limit_w=1e6)
    assert [v['kind'] for v in exp['violations']] == ['export_limit'] and exp['export_w'] > 1e6
    low = solve(network(**{'transformers.1.vk_percent': 40.0}), served={'residential': 9e6})
    assert any(v['kind'] == 'undervoltage' and v['element'] == 'DIST1_LV' for v in low['violations'])


def test_inconsistent_setpoints_are_rejected():
    net = network()
    with pytest.raises(ValueError, match='Grid outage'):
        solve(net, grid_outage=True, hydro=1e6)
    with pytest.raises(ValueError, match='de-energised'):
        solve(net, transformers_out={'HG001-P3-TRF002', 'HG001-P3-TRF003'})
    with pytest.raises(ValueError, match='No AC load mapping'):
        solve(net, served={'unknown_category': 1.0})
    both_out = solve(net, served={'station_auxiliary': 3e5}, transformers_out={'HG001-P3-TRF002', 'HG001-P3-TRF003'})
    assert both_out['tie_closed'] is False and 'DIST1_LV' not in both_out['bus_voltage_pu']


def test_network_config_is_validated_and_marked_provisional():
    assert NETWORK['provenance'] == 'synthetic_assumed' and NETWORK['status'].startswith('provisional')
    bad = copy.deepcopy(NETWORK)
    bad['lines'][0]['to_bus'] = 'NOWHERE'
    with pytest.raises(ValueError, match='Unknown buses'):
        acflow.NetworkConfig.model_validate(bad)
    bad = copy.deepcopy(NETWORK)
    bad['loads']['residential']['split'] = {'DIST1_LV': 0.6, 'DIST2_LV': 0.6}
    with pytest.raises(ValueError, match='sum to 1'):
        acflow.NetworkConfig.model_validate(bad)
    bad = copy.deepcopy(NETWORK)
    bad['transformers'][0]['extra'] = 1
    with pytest.raises(ValueError):
        acflow.NetworkConfig.model_validate(bad)


def test_missing_pandapower_fails_loudly(monkeypatch):
    monkeypatch.setitem(sys.modules, 'pandapower', None)
    with pytest.raises(RuntimeError, match='pandapower is not installed'):
        acflow.AcNetwork(NETWORK, GRID)


def test_route_accepts_strict_flag_only():
    client = TestClient(app)
    ok = client.post('/simulation/runs', json=request(hours=2))
    assert ok.status_code == 200 and 'electrical_ac' in ok.json()['summary']
    assert client.post('/simulation/runs', json={**request(hours=2), 'ac_load_flow': 'yes'}).status_code == 422
