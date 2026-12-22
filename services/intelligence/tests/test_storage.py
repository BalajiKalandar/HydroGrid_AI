"""DR-002 service-tank storage credit (provisional)."""
from functools import lru_cache

from app.config import read_config
from app.registry import registry
from app.simulation import run_simulation
from app.simulation.settings import scenarios


@lru_cache(maxsize=None)
def run(scenario_id, hours=24):
    sc = scenarios()[scenario_id]
    return run_simulation(dict(schema_version='1.0.0', scenario_id=scenario_id, dispatch_mode='hybrid', duration_hours=hours,
                               start_utc=sc.default_start_utc))


def test_tank_capacities_match_the_registry():
    cfg = read_config('config/water_network.json')['service_storage']
    assets, _, _ = registry()
    cap = {a['asset_code'][-6:]: a['design_parameters']['capacity_m3'] for a in assets if a['asset_code'][-6:-3] == 'SRV'}
    for svc in ('municipal', 'industrial'):
        assert cfg[svc]['capacity_m3'] == sum(cap[t] for t in cfg[svc]['tanks'])


def test_outage_is_bridged_by_tanks_down_to_the_reserve_and_ledger_closes():
    steps = run('SCN-010')['steps']
    outage = [s for s in steps if 'grid_outage_safe_shutdown_no_islanding' in s['reasons']]
    assert outage
    for s in outage:
        assert 'water_supplied_from_service_tanks' in s['reasons']
        assert s['service_storage']['municipal']['release_m3'] > 0
        assert s['supply']['municipal']['shortfall_m3'] < 1e-6 and s['supply']['industrial']['shortfall_m3'] < 1e-6
    for s in steps:
        assert abs(s['residual_supply_ledger_m3']) < 1e-6 and abs(s['residual_pumping_power_w']) < 1e-3
        for t in s['service_storage'].values():
            assert t['reserve_m3'] - 1e-6 <= t['end_m3'] <= t['capacity_m3'] + 1e-6
            assert abs(t['end_m3'] - (t['start_m3'] + t['refill_m3'] - t['release_m3'])) < 1e-6


def test_normal_day_never_draws_the_tanks():
    r = run('SCN-001')
    assert all(t['release_m3'] == 0 for s in r['steps'] for t in s['service_storage'].values())
    assert r['final_state']['tank_municipal_m3'] == r['initial_state']['tank_municipal_m3']
