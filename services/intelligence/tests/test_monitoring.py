"""M6 telemetry and detection: noise models, missing semantics, detections, isolation from truth, scoring."""
import copy
import inspect
import statistics
import uuid
from functools import lru_cache
import pytest
from pydantic import ValidationError
from app.config import load_case
from app.contracts import Observation
from app.detection import detect, evaluate
from app.monitoring import monitoring
from app.simulation import run_simulation
from app.simulation.settings import scenarios
from app.telemetry import NOISE, _truth, observations

CASE = load_case()


@lru_cache(maxsize=None)
def run(scenario_id, mode='water_priority', hours=48):
    sc = scenarios()[scenario_id]
    return run_simulation(dict(schema_version='1.0.0', scenario_id=scenario_id, dispatch_mode=mode, duration_hours=hours, start_utc=sc.default_start_utc))


@lru_cache(maxsize=None)
def mon(scenario_id, mode='water_priority'):
    return monitoring(run(scenario_id, mode))


def test_observations_follow_noise_models_and_are_reproducible():
    r = run('SCN-004')
    obs = observations(r)
    assert obs == observations(r)  # seeded per run and sensor
    steps = {s['step_index']: s for s in r['steps']}
    checked = 0
    for o in obs:
        truth = _truth(o['asset_code'], o['metric_code'], steps[o['step_index']], 3600)
        if truth is None:
            assert o['observed_value'] is None and o['quality_flag'] == 'missing'
            continue
        assert o['quality_flag'] == 'good' and o['provenance'] == 'simulated_observation'
        if o['metric_code'] in NOISE and truth > 0:
            kind, sigma = NOISE[o['metric_code']]
            scale = {'reading': truth, 'absolute': 1.0, 'full_scale': 100.0}[kind]
            assert abs(o['observed_value'] - truth) <= 5 * sigma * scale + 1000, o  # 5 sigma plus quantization
            checked += 1
    assert checked > 500
    assert len({o['observation_id'] for o in obs}) == len(obs)


def test_observation_contract_null_means_missing():
    o = observations(run('SCN-001'))[0]
    with pytest.raises(ValidationError):
        Observation.model_validate({**o, 'observed_value': None, 'quality_flag': 'good'})
    with pytest.raises(ValidationError):
        Observation.model_validate({**o, 'observed_value': 1.0, 'quality_flag': 'missing'})


def test_detectors_never_receive_truth_or_labels():
    assert list(inspect.signature(detect).parameters) == ['observations', 'case', 'meta']
    r = copy.deepcopy(run('SCN-009'))
    blind = copy.deepcopy(r)
    for s in blind['steps']:  # erase every ground-truth event and reason: detections must not change
        s['active_events'] = []
        s['reasons'] = [x for x in s['reasons'] if 'leak' not in x]
    assert monitoring(blind)['anomalies'] == mon('SCN-009')['anomalies']
    assert monitoring(blind)['detection_evaluation']['events'] == []  # only evaluation reads labels


def test_leak_detected_quickly_with_magnitude_estimate():
    m = mon('SCN-009')
    leaks = [a for a in m['anomalies'] if a['category'] == 'leak']
    assert len(leaks) == 1 and leaks[0]['asset_code'] == 'HG001-P4-MZN001'
    assert leaks[0]['estimated_magnitude']['value'] == pytest.approx(0.02, rel=0.1)
    e = m['detection_evaluation']
    assert e['recall'] == 1.0 and e['precision'] == 1.0 and e['mean_detection_delay_h'] <= 2


@pytest.mark.parametrize('scenario_id', ['SCN-001', 'SCN-002', 'SCN-003', 'SCN-004', 'SCN-005'])
@pytest.mark.parametrize('mode', ['water_priority', 'grid_priority', 'hybrid'])
def test_no_false_alarms_without_faults(scenario_id, mode):
    assert mon(scenario_id, mode)['anomalies'] == []


@pytest.mark.parametrize('scenario_id,mode,category,asset,max_delay', [
    ('SCN-010', 'water_priority', 'supply_interruption', 'HG001-P3-GRD001', 0),
    ('SCN-008', 'water_priority', 'transformer_overload', 'HG001-P3-TRF002', 12),
    ('SCN-007', 'water_priority', 'unit_unavailable_suspected', 'HG001-P4-PMP001', 12),
    ('SCN-006', 'grid_priority', 'unit_unavailable_suspected', 'HG001-P2-TRB001', 2),
])
def test_faults_detected_from_observations(scenario_id, mode, category, asset, max_delay):
    """Detection over 20 pinned noise draws, independent of the run ID (which changes with any engine code or
    input change). Every draw must detect the fault with no false positives; the delay bound applies to the
    median. Measured over 200 draws (2026-12-22): SCN-006 delay <= 2 h in 165/200, tail to 7 h; SCN-007
    <= 12 h in 197/200, tail 30 h; SCN-008 always 6 h; SCN-010 always 0 h; recall 1, no false positives."""
    m = mon(scenario_id, mode)
    assert any(a['category'] == category and a['asset_code'] == asset for a in m['anomalies'])
    delays = []
    for i in range(20):
        draw = copy.deepcopy(run(scenario_id, mode))
        draw['simulation_run_id'] = str(uuid.UUID(int=i * 7919 + 17))
        e = monitoring(draw)['detection_evaluation']
        assert e['recall'] == 1.0 and e['false_positive_detections'] == 0, f'draw {i}'
        delays.append(e['mean_detection_delay_h'])
    assert statistics.median(delays) <= max_delay, delays


def test_unobservable_faults_are_reported_as_missed():
    # A tripped turbine that dispatch never asks to run produces no power signature: honestly missed.
    e = mon('SCN-006', 'water_priority')['detection_evaluation']
    assert e['recall'] == 0.0 and e['missed_events'] == 1 and e['detections'] == 0


def test_evaluation_counts_false_positives():
    r = run('SCN-001')
    fake = copy.deepcopy(mon('SCN-009')['anomalies'])
    e = evaluate(fake, r['steps'])  # leak alarms on a run without a leak event
    assert e['false_positive_detections'] == len(fake) and e['precision'] == 0.0 and e['recall'] is None
