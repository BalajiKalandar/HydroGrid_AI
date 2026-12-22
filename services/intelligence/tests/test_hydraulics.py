"""B3b: opt-in steady-state hydraulic verification (WNTR) of the committed simplified water supply.

Since DR-001 the engine's own closed-form pumping (app/phases/water/pumping.py) is authoritative and
WNTR is the independent check: both must agree on lifts and pumping power.

Checks: default runs unchanged; the hydraulic solve never alters the supply ledger; flows mapped from
the ledger; independent Hazen-Williams re-calculation of pressures and lifts; pumping power from flow,
lift and efficiency; pressure-dependent leakage; pressure-band, pressure-deficient delivery and unserved
pumping detection; non-convergence and continuity failures reject the run; provisional config validation
and consistency with the accepted registry.
"""
import copy
import math
import sys
from functools import lru_cache
import pytest

pytest.importorskip('wntr')  # installed in the Docker image via the "hydraulics" extra

from fastapi.testclient import TestClient
from app.config import load_case, read_config
from app.main import app
from app.phases.water import hydraulics
from app.registry import registry
from app.simulation import run_simulation, SimulationValidationError
from app.simulation import engine
from app.simulation.settings import scenarios

CASE = load_case()
RHO, G = CASE['water_density_kg_m3'], CASE['gravity_m_s2']
NETWORK = read_config('config/water_network.json')
HYD_REASONS = {'hydraulic_constraint_violation_reported', 'hydraulic_velocity_warning'}


def request(scenario_id='SCN-001', mode='hybrid', hours=24, hyd=True, ac=False):
    return dict(schema_version='1.0.0', scenario_id=scenario_id, dispatch_mode=mode, duration_hours=hours,
                start_utc=scenarios()[scenario_id].default_start_utc, hydraulic_network=hyd, ac_load_flow=ac)


@lru_cache(maxsize=None)
def run(scenario_id='SCN-001', mode='hybrid', hours=24, hyd=True):
    return run_simulation(request(scenario_id, mode, hours, hyd))


def without_hyd(step):
    s = {k: v for k, v in step.items() if k != 'hydraulic'}
    s['reasons'] = [r for r in s['reasons'] if r not in HYD_REASONS]
    return s


def hazen_williams_loss_m(q, length, diameter, c):
    """SI Hazen-Williams head loss, the formula EPANET/WNTR use: 10.667 L Q^1.852 / (C^1.852 D^4.871)."""
    return 10.667 * length * q ** 1.852 / (c ** 1.852 * diameter ** 4.871)


def with_tank_head(cfg, tank, head):
    cfg = copy.deepcopy(cfg)
    cfg['distribution']['tanks'][tank]['head_m'] = head
    inlet = cfg['transmission']['destinations'][f'{tank}_IN']
    inlet['required_residual_m'] = head - inlet['elevation_m']
    return cfg


def patched_network(monkeypatch, cfg):
    original = engine.read_config

    def patched(name='case.json'):
        return copy.deepcopy(cfg) if name == 'config/water_network.json' else original(name)
    monkeypatch.setattr(engine, 'read_config', patched)


def test_default_run_has_no_hydraulic_output():
    r = run(hyd=False)
    assert r['request']['hydraulic_network'] is False
    assert all('hydraulic' not in s for s in r['steps'])
    assert 'hydraulic' not in r['summary'] and 'water_network_hydraulic_verification' not in r['solvers']
    assert r['limitations'] == engine.LIMITATIONS


def test_hydraulic_verification_never_changes_the_committed_supply():
    off, on = run(hyd=False), run()
    assert [without_hyd(s) for s in on['steps']] == [without_hyd(s) for s in off['steps']]
    assert on['final_state'] == off['final_state']
    assert on['solvers']['water_network'] == 'simplified_mass_balance_fallback'  # ledger label unchanged
    assert on['solvers']['water_network_hydraulic_verification'].startswith(hydraulics.SOLVER)
    assert on['limitations'][-len(engine.HYDRAULIC_LIMITATIONS):] == engine.HYDRAULIC_LIMITATIONS


def test_flows_are_taken_from_the_ledger_and_conserved():
    r = run()
    dt = r['step_seconds']
    dest = NETWORK['transmission']['destinations']
    for s in r['steps']:
        h, sup = s['hydraulic'], s['supply']
        t = h['transmission']
        assert t['WTP001_IN']['flow_m3_s'] == pytest.approx(sup['municipal']['withdrawal_m3'] / dt)
        assert t['ITP001_IN']['flow_m3_s'] == pytest.approx(sup['industrial']['withdrawal_m3'] / dt)
        assert sum(t[f'AZN00{i}']['flow_m3_s'] for i in range(1, 6)) == pytest.approx(sup['agricultural']['withdrawal_m3'] / dt)
        assert sum(t[f'SRV00{i}_IN']['flow_m3_s'] for i in range(1, 5)) == pytest.approx(sup['municipal']['conveyed_m3'] / dt)
        assert t['SRV005_IN']['flow_m3_s'] == pytest.approx(sup['industrial']['conveyed_m3'] / dt)
        muni = sum(h['service'][f'MZN00{i}']['delivered_m3_s'] for i in range(1, 5)) * dt
        assert muni == pytest.approx(sup['municipal']['delivered_m3'] + sup['municipal']['distribution_loss_m3'], rel=1e-9)
        assert h['continuity_residual_m3_s'] <= NETWORK['solver']['continuity_tolerance_m3_s']
        assert set(t) == set(dest)


def test_pressures_and_lifts_match_hand_calculation():
    s = run()['steps'][3]
    h = s['hydraulic']
    d = NETWORK['transmission']['destinations']['WTP001_IN']
    q = h['transmission']['WTP001_IN']['flow_m3_s']
    gravity = h['lower_source_head_m'] - d['elevation_m'] - hazen_williams_loss_m(q, d['length_m'], d['diameter_m'], d['hazen_williams_c'])
    assert h['transmission']['WTP001_IN']['gravity_pressure_m'] == pytest.approx(gravity, abs=1e-3)
    assert h['transmission']['WTP001_IN']['required_lift_m'] == pytest.approx(d['required_residual_m'] - gravity, abs=1e-3)
    # Low pressure zone is radial: tank head - ground - one pipe's loss.
    tank = NETWORK['distribution']['tanks']['SRV001']
    pipe = next(p for p in NETWORK['distribution']['pipes'] if p['id'] == 'SRV001-MZN001')
    node = h['service']['MZN001']
    expected = tank['head_m'] - NETWORK['distribution']['service_nodes']['MZN001']['elevation_m'] - \
        hazen_williams_loss_m(node['delivered_m3_s'], pipe['length_m'], pipe['diameter_m'], pipe['hazen_williams_c'])
    assert node['pressure_m'] == pytest.approx(expected, abs=1e-3)
    eta = CASE['provisional']['distribution_efficiency']
    assert h['pumping_power_w'] == pytest.approx(sum(RHO * G * t['flow_m3_s'] * t['required_lift_m'] / eta
                                                     for t in h['transmission'].values()))
    assert h['engine_pumping_power_w'] == pytest.approx(s['distribution_pumping_w'])
    # DR-001: the engine's closed-form lift agrees with WNTR's independent solve, stage by stage.
    for dest, st in s['pumping_stages'].items():
        assert st['lift_m'] == pytest.approx(h['transmission'][dest]['required_lift_m'], abs=1e-3), dest
    assert h['pumping_power_w'] == pytest.approx(h['engine_pumping_power_w'], rel=1e-4)
    assert h['delta_vs_engine']['pumping_power_w'] == pytest.approx(h['pumping_power_w'] - h['engine_pumping_power_w'])
    # Deprecated pre-DR-001 names stay as aliases for existing consumers (frontend F5 view).
    assert h['simplified_pumping_power_w'] == h['engine_pumping_power_w'] and h['delta_vs_simplified'] == h['delta_vs_engine']


def test_nominal_supply_meets_the_municipal_pressure_band_and_is_summarised():
    r = run(hours=48)
    a = r['summary']['hydraulic']
    assert a['steps_solved'] == 48 and a['steps_with_violations'] == 0 and a['violation_counts'] == {}
    w = CASE['water']
    assert w['pressure_min_m'] <= a['min_service_pressure_m'] <= a['max_service_pressure_m'] <= w['pressure_max_m']
    assert a['hydraulic_pumping_wh'] == pytest.approx(sum(s['hydraulic']['pumping_power_w'] for s in r['steps']))
    assert a['engine_pumping_wh'] == pytest.approx(r['summary']['energy_wh']['distribution_pumping'])
    assert a['simplified_pumping_wh'] == a['engine_pumping_wh']  # deprecated alias
    assert a['hydraulic_pumping_wh'] == pytest.approx(a['engine_pumping_wh'], rel=1e-4), 'DR-001: engine and WNTR agree'
    assert a['max_abs_pumping_delta_vs_engine_w'] <= 1e-4 * max(s['distribution_pumping_w'] for s in r['steps'])
    assert a['max_required_lift_m'] > CASE['provisional']['distribution_head_m'], 'terrain needs more than the old 30 m surrogate'


def test_hydraulic_run_is_deterministic():
    assert run_simulation(request(hours=3)) == run_simulation(request(hours=3))


def test_hydraulic_output_is_identical_across_processes_and_hash_seeds():
    """WNTRSimulator differs in the last ulp run to run; quantised outputs must not."""
    import json, os, subprocess
    code = ('import json,sys; from app.config import canonical_sha256; from app.simulation import run_simulation; '
            'print(canonical_sha256(run_simulation(json.loads(sys.argv[1]))))')
    digests = {subprocess.run([sys.executable, '-c', code, json.dumps(request('SCN-009', hours=14))], check=True,
                              capture_output=True, text=True, env={**os.environ, 'PYTHONHASHSEED': seed}).stdout.strip()
               for seed in ('1', '7919', '104729')}
    assert len(digests) == 1


def test_leak_is_pressure_dependent_at_the_target_zone():
    r = run('SCN-009', hours=48)
    ev = scenarios()['SCN-009'].physical_events[0]
    node = ev.target_asset_code.removeprefix('HG001-P4-')
    p_ref = NETWORK['leak']['reference_pressure_m']
    active = range(ev.start_offset_h, ev.start_offset_h + ev.duration_h)
    for s in r['steps']:
        svc = s['hydraulic']['service']
        engine_leak = s['supply']['municipal']['leakage_m3'] / 3600
        if s['step_index'] in active:
            assert engine_leak > 0
            assert svc[node]['leak_m3_s'] == pytest.approx(engine_leak * math.sqrt(svc[node]['pressure_m'] / p_ref), rel=1e-6)
        assert all(v['leak_m3_s'] == 0 for k, v in svc.items() if k != node or s['step_index'] not in active)
    assert r['summary']['hydraulic']['leakage_delta_m3'] == pytest.approx(
        sum(sum(v['leak_m3_s'] for v in s['hydraulic']['service'].values()) * 3600 - s['supply']['municipal']['leakage_m3']
            for s in r['steps']))


def test_grid_outage_stops_pumped_delivery_so_no_unpowered_pumping_remains():
    """DR-001 E1: unpowered pumps deliver nothing, so WNTR finds no pumping without power."""
    r = run('SCN-010')
    ev = scenarios()['SCN-010'].physical_events[0]
    outage = set(range(ev.start_offset_h, ev.start_offset_h + ev.duration_h))
    for s in r['steps']:
        kinds = [v['kind'] for v in s['hydraulic']['violations']]
        assert 'pumping_power_not_served' not in kinds
        if s['step_index'] in outage:
            assert 'water_delivery_limited_by_pumping_power' in s['reasons']
            assert s['hydraulic']['pumping_power_w'] == pytest.approx(0, abs=1.0)
    assert 'pumping_power_not_served' not in r['summary']['hydraulic']['violation_counts']


def test_unserved_pumping_is_still_detected(monkeypatch):
    """The violation remains as a guard: forced if the served pumping budget is understated."""
    original = hydraulics.HydraulicNetwork.solve

    def understated(self, *args, **kwargs):
        kwargs['served_pumping_w'] = {k: 0.0 for k in kwargs['served_pumping_w']}
        return original(self, *args, **kwargs)
    monkeypatch.setattr(hydraulics.HydraulicNetwork, 'solve', understated)
    s = run_simulation(request(hours=1))['steps'][0]
    assert 'pumping_power_not_served' in {v['kind'] for v in s['hydraulic']['violations']}


def test_pressure_violations_and_deficient_delivery_are_reported(monkeypatch):
    cfg = with_tank_head(NETWORK, 'SRV001', 645.0)  # low zone: 45.5 m static, above the band
    for tank in ('SRV002', 'SRV003', 'SRV004'):  # whole looped high zone lowered: MZN004 starved
        cfg = with_tank_head(cfg, tank, 632.0)
    patched_network(monkeypatch, cfg)
    s = run_simulation(request(hours=1))['steps'][0]
    kinds = {(v['element'], v['kind']) for v in s['hydraulic']['violations']}
    assert ('MZN001', 'overpressure') in kinds
    assert ('MZN004', 'underpressure') in kinds and ('MZN004', 'pressure_deficient_delivery') in kinds
    node = s['hydraulic']['service']['MZN004']
    assert node['delivered_m3_s'] < node['requested_m3_s']
    assert s['hydraulic']['delta_vs_engine']['service_delivered_m3'] < 0
    assert 'hydraulic_constraint_violation_reported' in s['reasons']


def test_velocity_warning(monkeypatch):
    cfg = copy.deepcopy(NETWORK)
    cfg['transmission']['destinations']['WTP001_IN']['diameter_m'] = 0.2
    patched_network(monkeypatch, cfg)
    s = run_simulation(request(hours=1))['steps'][0]
    assert any(w['element'] == 'WTP001_IN' and w['kind'] == 'velocity_warning' for w in s['hydraulic']['warnings'])
    assert 'hydraulic_velocity_warning' in s['reasons']


def test_non_convergence_rejects_the_run_without_fallback(monkeypatch):
    import wntr
    original = wntr.sim.WNTRSimulator.run_sim

    def one_iteration(self, *args, **kwargs):
        return original(self, *args, **{**kwargs, 'solver_options': {'MAXITER': 1}})
    monkeypatch.setattr(wntr.sim.WNTRSimulator, 'run_sim', one_iteration)
    with pytest.raises(SimulationValidationError) as error:
        run_simulation(request(hours=1))
    assert error.value.details['reason'] == 'hydraulic_not_converged' and error.value.details['step_index'] == 0


def test_continuity_failure_rejects_the_run(monkeypatch):
    monkeypatch.setattr(hydraulics.HydraulicNetwork, '_continuity', staticmethod(lambda wn, res: 1.0))
    with pytest.raises(SimulationValidationError) as error:
        run_simulation(request(hours=1))
    assert error.value.details['reason'] == 'hydraulic_residual'


def test_network_config_is_validated_and_marked_provisional():
    assert NETWORK['provenance'] == 'synthetic_assumed' and NETWORK['status'].startswith('provisional')
    hydraulics.NetworkConfig.model_validate(NETWORK)
    bad = copy.deepcopy(NETWORK)
    bad['transmission']['destinations']['SRV002_IN']['required_residual_m'] = 10.0
    with pytest.raises(ValueError, match='reach the tank operating level'):
        hydraulics.NetworkConfig.model_validate(bad)
    bad = copy.deepcopy(NETWORK)
    bad['transmission']['destinations']['AZN001']['share'] = 0.5
    with pytest.raises(ValueError, match='sum to 1'):
        hydraulics.NetworkConfig.model_validate(bad)
    bad = copy.deepcopy(NETWORK)
    bad['distribution']['pipes'][0]['to'] = 'NOWHERE'
    with pytest.raises(ValueError, match='unknown node'):
        hydraulics.NetworkConfig.model_validate(bad)
    bad = copy.deepcopy(NETWORK)
    bad['transmission']['destinations']['AZN001']['flow'] = 'made_up'
    with pytest.raises(ValueError, match='Unknown flow'):
        hydraulics.NetworkConfig.model_validate(bad)


def test_network_elevations_match_the_accepted_registry():
    assets = {a['asset_code'] if isinstance(a, dict) else a.asset_code: a if isinstance(a, dict) else a.model_dump()
              for a in registry()[0]}
    elev = lambda code: assets[f'HG001-P4-{code}']['elevation_m']
    t, d = NETWORK['transmission'], NETWORK['distribution']
    for name, dest in t['destinations'].items():
        assert dest['elevation_m'] == pytest.approx(elev(name.removesuffix('_IN')), abs=0.05), name
    for name, node in {**d['tanks'], **d['service_nodes']}.items():
        assert node['elevation_m'] == pytest.approx(elev(name), abs=0.05), name
    assert t['sources']['RES002']['elevation_m'] == pytest.approx(CASE['lower']['bottom_elevation_m'], abs=0.001)


def test_missing_wntr_fails_loudly(monkeypatch):
    monkeypatch.setitem(sys.modules, 'wntr', None)
    with pytest.raises(RuntimeError, match='wntr is not installed'):
        hydraulics.HydraulicNetwork(NETWORK, CASE['water'], CASE['provisional'], RHO, G)


def test_route_accepts_strict_flag_and_combines_with_ac():
    pytest.importorskip('pandapower')
    client = TestClient(app)
    ok = client.post('/simulation/runs', json=request(hours=2, ac=True))
    assert ok.status_code == 200
    body = ok.json()
    assert {'hydraulic', 'electrical_ac'} <= set(body['summary'])
    assert all({'hydraulic', 'ac'} <= set(s) for s in body['steps'])
    assert client.post('/simulation/runs', json={**request(hours=2), 'hydraulic_network': 'yes'}).status_code == 422
