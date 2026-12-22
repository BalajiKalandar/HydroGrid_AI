"""DR-001 (Option B + E1): distribution and irrigation pumping power from the dynamic lift.

Checks: closed-form lift and power against a hand calculation; dynamic source head; gravity supply
needs no power; separate electrical categories without double counting; all scenarios x dispatch modes
conserve water and electricity with pumped deliveries using exactly the served pumping power;
complete (grid outage) and partial (import-limited) power shortages reduce pumped deliveries in water
priority order with explicit shortfalls; leakage, drought and reservoir boundaries; shed-order validation.
WNTR agreement is tested in test_hydraulics.py.
"""
import copy
from functools import lru_cache
import pytest

from app.config import load_case, read_config
from app.phases.water import network as p4
from app.phases.water import pumping
from app.simulation import run_simulation
from app.simulation import engine
from app.simulation.settings import DispatchSettings, LOAD_CATEGORIES, Scenario, scenarios

CASE = load_case()
RHO, G = CASE['water_density_kg_m3'], CASE['gravity_m_s2']
ETA = CASE['provisional']['distribution_efficiency']
NETWORK = read_config('config/water_network.json')
MODES = ('water_priority', 'grid_priority', 'hybrid', 'manual')
PUMPED = ('municipal', 'industrial', 'agricultural')
DT = CASE['step_seconds']


def model(cfg=NETWORK):
    return pumping.PumpingModel(cfg, ETA, RHO, G)


def request(scenario_id='SCN-001', mode='hybrid', hours=None, **extra):
    sc = scenarios()[scenario_id]
    return dict(schema_version='1.0.0', scenario_id=scenario_id, dispatch_mode=mode,
                duration_hours=hours or sc.duration_hours, start_utc=sc.default_start_utc, **extra)


@lru_cache(maxsize=None)
def run(scenario_id='SCN-001', mode='hybrid'):
    extra = {'manual_pump_fraction': 0.5} if mode == 'manual' else {}
    return run_simulation(request(scenario_id, mode, **extra))


def hazen_williams_loss_m(q, length, diameter, c):
    return 10.667 * length * q ** 1.852 / (c ** 1.852 * diameter ** 4.871)


def test_stage_lift_and_power_match_hand_calculation():
    flows = {'municipal_withdrawal': 0.10, 'industrial_withdrawal': 0.06, 'agricultural_withdrawal': 0.40,
             'municipal_treated': 0.09, 'industrial_treated': 0.05}
    stage = 540.0
    st = model().stages(flows, stage)
    d = NETWORK['transmission']['destinations']['WTP001_IN']
    hf = hazen_williams_loss_m(0.10, d['length_m'], d['diameter_m'], d['hazen_williams_c'])
    lift = d['elevation_m'] + d['required_residual_m'] + hf - stage
    assert st['WTP001_IN']['friction_m'] == pytest.approx(hf)
    assert st['WTP001_IN']['lift_m'] == pytest.approx(lift)
    assert st['WTP001_IN']['power_w'] == pytest.approx(RHO * G * 0.10 * lift / ETA)
    # Treated water is lifted from the fixed clearwell, shared across the service tanks.
    d = NETWORK['transmission']['destinations']['SRV001_IN']
    cw = NETWORK['transmission']['sources'][d['source']]['head_m']
    q = 0.09 * d['share']
    lift = d['elevation_m'] + d['required_residual_m'] + hazen_williams_loss_m(q, d['length_m'], d['diameter_m'], d['hazen_williams_c']) - cw
    assert st['SRV001_IN']['flow_m3_s'] == pytest.approx(q)
    assert st['SRV001_IN']['power_w'] == pytest.approx(RHO * G * q * lift / ETA)
    totals = pumping.PumpingModel.totals(st)
    assert set(totals) == set(pumping.LOADS)
    assert sum(totals.values()) == pytest.approx(sum(s['power_w'] for s in st.values()))
    assert totals['irrigation_pumping'] == pytest.approx(sum(s['power_w'] for s in st.values() if s['service'] == 'agricultural'))


def test_lift_follows_the_lower_reservoir_stage_but_not_the_clearwells():
    flows = {k: 0.1 for k in ('municipal_withdrawal', 'industrial_withdrawal', 'agricultural_withdrawal',
                              'municipal_treated', 'industrial_treated')}
    low, high = model().stages(flows, 530.0), model().stages(flows, 545.0)
    for name, d in NETWORK['transmission']['destinations'].items():
        if NETWORK['transmission']['sources'][d['source']]['head'] == 'lower_reservoir_stage':
            assert high[name]['lift_m'] == pytest.approx(low[name]['lift_m'] - 15.0), name
        else:
            assert high[name]['lift_m'] == low[name]['lift_m'], name


def test_gravity_fed_destination_needs_no_power_and_zero_flow_needs_none():
    flows = {k: 0.1 for k in ('municipal_withdrawal', 'industrial_withdrawal', 'agricultural_withdrawal',
                              'municipal_treated', 'industrial_treated')}
    st = model().stages(flows, 2000.0)  # hypothetical stage far above every raw-water destination
    for name, d in NETWORK['transmission']['destinations'].items():
        if d['source'] == 'RES002':
            assert st[name]['lift_m'] == 0 and st[name]['power_w'] == 0, name
    zero = model().stages({k: 0.0 for k in flows}, 530.0)
    assert all(s['power_w'] == 0 and s['friction_m'] == 0 for s in zero.values())


def test_every_destination_maps_to_exactly_one_pumping_category():
    bad = copy.deepcopy(NETWORK)
    bad['transmission']['destinations']['WTP001_IN']['flow'] = 'return_pumping'
    with pytest.raises(ValueError):
        model(bad)
    assert set(LOAD_CATEGORIES) >= set(pumping.LOADS)


def test_shed_order_must_list_every_load_exactly_once():
    cfg = read_config('config/dispatch.json')
    DispatchSettings.model_validate(cfg)
    for broken in (cfg['load_shed_order'][:-1], cfg['load_shed_order'] + ['irrigation_pumping'],
                   [k for k in cfg['load_shed_order'] if k != 'water_distribution_pumping']):
        with pytest.raises(ValueError):
            DispatchSettings.model_validate({**cfg, 'load_shed_order': broken})
    order = cfg['load_shed_order']
    # Irrigation pumping is shed with agriculture; drinking-water pumping only after all consumer loads.
    assert order.index('irrigation_pumping') < order.index('commercial')
    assert order.index('water_distribution_pumping') > order.index('residential')
    assert order.index('water_distribution_pumping') < order.index('water_infrastructure')


def test_pumping_is_a_separate_load_and_not_double_counted():
    base, leak = run('SCN-001'), run('SCN-009')  # same start, forcing and loads; the leak changes flows
    for a, b in zip(base['steps'], leak['steps']):
        assert a['load_demand_w']['water_infrastructure'] == b['load_demand_w']['water_infrastructure']
        for s in (a, b):
            assert set(s['load_demand_w']) == {'return_pump', *LOAD_CATEGORIES}
            used = pumping.PumpingModel.totals(s['pumping_stages'])
            assert s['water_distribution_pumping_w'] == pytest.approx(used['water_distribution_pumping'])
            assert s['irrigation_pumping_w'] == pytest.approx(used['irrigation_pumping'])
            assert s['distribution_pumping_w'] == pytest.approx(s['water_distribution_pumping_w'] + s['irrigation_pumping_w'])
            # Unconstrained: demand equals the pumping the delivered water needs.
            for cat in pumping.LOADS:
                assert s['load_demand_w'][cat] == pytest.approx(used[cat])
    demand = read_config('config/demand.json')['categories']['water_infrastructure']
    assert demand['average_w'] < 500000, 'treatment and auxiliaries only; pumping is no longer in this profile'


def test_leakage_raises_municipal_pumping_only_while_active():
    base, leak = run('SCN-001'), run('SCN-009')
    ev = scenarios()['SCN-009'].physical_events[0]
    active = range(ev.start_offset_h, ev.start_offset_h + ev.duration_h)
    for a, b in zip(base['steps'], leak['steps']):
        wd = lambda s: sum(x['power_w'] for x in s['pumping_stages'].values() if x['service'] == 'municipal')
        if b['step_index'] in active:
            assert b['supply']['municipal']['withdrawal_m3'] > a['supply']['municipal']['withdrawal_m3']
            assert wd(b) > wd(a)
        elif b['step_index'] < ev.start_offset_h:
            assert wd(b) == pytest.approx(wd(a))


@pytest.mark.parametrize('mode', MODES)
@pytest.mark.parametrize('scenario_id', [f'SCN-{i:03d}' for i in range(1, 11)])
def test_every_scenario_and_mode_conserves_and_uses_exactly_the_served_pumping_power(scenario_id, mode):
    r = run(scenario_id, mode)
    assert r['validation']['passed']
    assert abs(r['validation']['max_abs_residual']['residual_pumping_power_w']) <= 0.01
    ew = r['summary']['energy_wh']
    hours = DT / 3600
    for cat in pumping.LOADS:
        assert ew[cat] == pytest.approx(sum(s[f'{cat}_w'] for s in r['steps']) * hours)
        assert ew['unserved_by_category'][cat] == pytest.approx(sum(s['load_unserved_w'][cat] for s in r['steps']) * hours)
    assert ew['distribution_pumping'] == pytest.approx(ew['water_distribution_pumping'] + ew['irrigation_pumping'])
    for s in r['steps']:
        for cat in pumping.LOADS:
            assert s[f'{cat}_w'] <= s['load_served_w'][cat] + 0.01
        limited = 'water_delivery_limited_by_pumping_power' in s['reasons']
        if limited:
            assert 'water_supply_shortfall_recorded' in s['reasons']
            assert sum(s['supply'][c]['shortfall_m3'] for c in PUMPED) > 0
        else:
            for cat in pumping.LOADS:
                assert s['load_unserved_w'][cat] <= 0.01 or s[f'{cat}_w'] <= s['load_served_w'][cat] + 0.01
        for c, v in s['supply'].items():
            assert v['delivered_m3'] + v['shortfall_m3'] == pytest.approx(v['target_delivery_m3'])


def test_complete_outage_stops_pumped_delivery_and_keeps_the_water_in_storage():
    r, base = run('SCN-010', 'water_priority'), run('SCN-001', 'water_priority')  # same start and forcing
    ev = scenarios()['SCN-010'].physical_events[0]
    outage = range(ev.start_offset_h, ev.start_offset_h + ev.duration_h)
    for s, b in zip(r['steps'], base['steps']):
        if s['step_index'] in outage:
            assert all(s['load_served_w'][c] == 0 for c in pumping.LOADS)
            assert s['distribution_pumping_w'] == 0
            assert 'water_delivery_limited_by_pumping_power' in s['reasons']
            for name, st in s['pumping_stages'].items():
                assert st['flow_m3_s'] == 0 or st['lift_m'] == 0, name  # only gravity flow could continue
            for c in PUMPED:
                v = s['supply'][c]
                # DR-002: only service-tank water (gravity, no pumping power) reaches users; nothing is withdrawn for it.
                assert v['withdrawal_m3'] == 0
                if v.get('tank_release_m3', 0) > 0:
                    assert 'water_supplied_from_service_tanks' in s['reasons'] and v['delivered_m3'] > 0
                else:
                    assert v['delivered_m3'] == 0
                assert v['delivered_m3'] + v['shortfall_m3'] == pytest.approx(v['target_delivery_m3'])
            assert s['supply']['agricultural']['delivered_m3'] == 0  # irrigation has no tank
            env = s['supply']['environment']
            assert env['delivered_m3'] == pytest.approx(env['target_delivery_m3'])  # gravity release continues
            assert s['supply_withdrawal_m3'] == pytest.approx(env['withdrawal_m3'])
            assert s['supply_withdrawal_m3'] < b['supply_withdrawal_m3']
        elif s['step_index'] < ev.start_offset_h:
            assert s['supply'] == b['supply']
        else:
            assert 'water_delivery_limited_by_pumping_power' not in s['reasons']
            assert all(s['supply'][c]['shortfall_m3'] == 0 for c in PUMPED)
    for c in PUMPED:
        assert r['summary']['water_m3']['shortfall'][c] == pytest.approx(sum(s['supply'][c]['shortfall_m3'] for s in r['steps']))
    assert sum(r['summary']['water_m3']['shortfall'][c] for c in PUMPED) > 0
    # Undelivered water stays in the lower reservoir (no silent loss): storage ends higher than without the outage.
    end = ev.start_offset_h + ev.duration_h - 1
    assert r['steps'][end]['lower_storage_end_m3'] > base['steps'][end]['lower_storage_end_m3']


def test_partial_power_shortage_sheds_irrigation_before_drinking_water(monkeypatch):
    """Import limit lowered (test-only fault, provisional limit) so the drought evening peak cannot be met."""
    req = request('SCN-003', 'water_priority')
    base = run_simulation(req)['steps'][37]
    d = base['load_demand_w']
    keep = 1 - CASE['provisional']['electrical_loss_fraction']
    ahead = ('return_pump', 'agricultural', 'irrigation_pumping', 'commercial', 'industrial', 'residential')
    case = copy.deepcopy(CASE)
    case['grid']['import_limit_w'] = base['import_w'] - (sum(d[k] for k in ahead) + 0.5 * d['water_distribution_pumping']) / keep
    monkeypatch.setattr(engine, 'load_case', lambda: copy.deepcopy(case))
    r = run_simulation(req)
    assert r['validation']['passed']
    s = r['steps'][37]
    assert s['load_unserved_w']['irrigation_pumping'] > 0 and s['load_unserved_w']['residential'] > 0
    assert 'water_delivery_limited_by_pumping_power' in s['reasons']
    assert s['supply']['agricultural']['shortfall_m3'] > 0
    assert s['irrigation_pumping_w'] <= s['load_served_w']['irrigation_pumping'] + 0.01
    # Drinking water and industry keep their full delivery while their pumping is served.
    if s['load_unserved_w']['water_distribution_pumping'] == 0:
        assert s['supply']['municipal']['shortfall_m3'] == 0 and s['supply']['industrial']['shortfall_m3'] == 0
    assert abs(s['residual_pumping_power_w']) <= 0.01


def _limit(budget_wd, budget_irr):
    reqs = p4.requirements(CASE['water'], DT)
    fractions = {r['category']: 1.0 for r in reqs}
    m = model()
    vols = {r['category']: p4.service(r, 1.0) for r in reqs}
    full = {svc: m.service_power_w(svc, vols, DT, 535.0) for svc in PUMPED}
    out, used = m.limit_to_power(reqs, fractions, {'water_distribution_pumping': budget_wd(full), 'irrigation_pumping': budget_irr(full)},
                                 DT, 535.0, p4.service)
    return full, out, used


def test_limit_to_power_serves_municipal_before_industrial():
    full, out, used = _limit(lambda f: f['municipal'] + 0.5 * f['industrial'], lambda f: f['agricultural'])
    assert out['municipal'] == 1.0 and 0 < out['industrial'] < 1 and out['agricultural'] == 1.0
    assert out['environment'] == 1.0
    assert used['water_distribution_pumping'] == pytest.approx(full['municipal'] + 0.5 * full['industrial'], rel=1e-9)
    full, out, used = _limit(lambda f: 0.4 * f['municipal'], lambda f: 0.0)
    assert 0 < out['municipal'] < 1 and out['industrial'] == 0 and out['agricultural'] == 0
    assert used['water_distribution_pumping'] == pytest.approx(0.4 * full['municipal'], rel=1e-9)
    assert used['irrigation_pumping'] == 0


def test_limit_to_power_never_exceeds_the_budget_and_is_monotone():
    previous = -1.0
    for share in (0.0, 0.1, 0.33, 0.5, 0.9, 1.0):
        full, out, used = _limit(lambda f: share * (f['municipal'] + f['industrial']), lambda f: share * f['agricultural'])
        assert used['water_distribution_pumping'] <= share * (full['municipal'] + full['industrial']) * (1 + 1e-9) + 1e-6
        assert used['irrigation_pumping'] <= share * full['agricultural'] * (1 + 1e-9) + 1e-6
        # Friction makes power super-linear in flow, so a power share serves at least that share of the water.
        assert share - 1e-9 <= out['agricultural'] <= 1.0
        assert out['municipal'] >= previous
        previous = out['municipal']


def test_drought_and_reservoir_minimum_bound_pumping_by_the_water_available():
    sc = scenarios()['SCN-003'].model_dump()
    lw = CASE['lower']
    sc['initial_state'] = {**sc['initial_state'], 'lower_storage_m3': lw['min_storage_m3'] + 500.0}
    r = run_simulation(request('SCN-003', 'water_priority', hours=3), scenario=Scenario.model_validate(sc))
    assert r['validation']['passed']
    s = r['steps'][0]
    assert s['supply_withdrawal_m3'] <= 500.0 + 1e-6
    assert all(s['supply'][c]['delivered_m3'] == 0 for c in PUMPED)
    assert s['distribution_pumping_w'] == 0
    assert 'water_delivery_limited_by_pumping_power' not in s['reasons']  # water, not power, is the limit
    drought = run('SCN-003', 'water_priority')
    assert drought['validation']['passed']
    # Lower stage is lower in drought, so the same raw-water flow needs more lift than in normal operation.
    assert min(s['pumping_lower_stage_m'] for s in drought['steps']) < min(s['pumping_lower_stage_m'] for s in run('SCN-001', 'water_priority')['steps'])
