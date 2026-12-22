"""What-if runs: user events are added to the scenario's own, validated by the same rules, and change the run."""
import pytest
from pydantic import ValidationError
from app.contracts import RunRequest
from app.simulation.engine import run_simulation
from app.simulation.settings import scenarios

TRIP = dict(event_type='pump_trip', target_asset_code='HG001-P4-PMP001', start_offset_h=6, duration_h=10, parameters={})


def req(**extra):
    sc = scenarios()['SCN-001']
    return dict(schema_version='1.0.0', scenario_id='SCN-001', dispatch_mode='water_priority', duration_hours=24,
                start_utc=sc.default_start_utc, **extra)


def test_custom_event_runs_and_is_recorded():
    base, what_if = run_simulation(req()), run_simulation(req(extra_events=[TRIP]))
    assert 'extra_events' not in base['request']
    assert what_if['request']['extra_events'] == [TRIP]
    assert what_if['simulation_run_id'] != base['simulation_run_id']
    assert what_if['scenario_name'].endswith('+ 1 custom event')
    for s in what_if['steps']:
        active = 6 <= s['step_index'] < 16
        assert any(e['target_asset_code'] == 'HG001-P4-PMP001' for e in s['active_events']) == active
        if active:
            assert s['pump_unit_status'][0] == 'faulted' and s['pump_unit_power_w'][0] == 0
    assert run_simulation(req(extra_events=[TRIP]))['simulation_run_id'] == what_if['simulation_run_id']


@pytest.mark.parametrize('events', [
    [dict(TRIP, target_asset_code='HG001-P2-TRB001')],                      # wrong target for the type
    [dict(TRIP, start_offset_h=24)],                                         # starts after the run
    [dict(TRIP, parameters={'leak_m3_s': 0.01})],                            # parameter not used by a trip
    [TRIP, dict(TRIP, start_offset_h=10)],                                   # overlapping duplicate
    [dict(event_type='pipeline_leak', target_asset_code='HG001-P4-MZN001', start_offset_h=0, duration_h=4, parameters={'leak_m3_s': 0.5})],
    [dict(TRIP, start_offset_h=i) for i in range(0, 21, 3)],                 # more than six
])
def test_invalid_custom_events_are_rejected(events):
    with pytest.raises(ValidationError):
        RunRequest.model_validate(req(extra_events=events))


def test_custom_event_cannot_overlap_the_scenarios_own():
    sc = scenarios()['SCN-007']  # return pump PMP001 tripped for the whole run
    with pytest.raises(ValueError, match='overlaps'):
        run_simulation(dict(req(extra_events=[TRIP]), scenario_id='SCN-007', start_utc=sc.default_start_utc))
