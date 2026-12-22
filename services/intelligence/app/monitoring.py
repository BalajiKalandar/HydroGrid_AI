"""Telemetry -> detection -> evaluation for one validated run, with contract validation of every record."""
from .config import load_case
from .contracts import Anomaly, Observation
from .detection import DETECTOR_VERSION, detect, evaluate
from .telemetry import observations


def monitoring(result):
    obs = observations(result)
    for o in obs:
        Observation.model_validate(o)
    meta = {'simulation_run_id': result['simulation_run_id'], 'scenario_id': result['scenario_id'],
            'timestamps': {s['step_index']: s['interval_end_utc'] for s in result['steps']}}
    # Detectors receive observations and design configuration only — never result['steps'] (truth).
    anomalies = detect(obs, load_case(), meta)
    for a in anomalies:
        Anomaly.model_validate(a)
    return {'observations': obs, 'anomalies': anomalies,
            'detection_evaluation': {**evaluate(anomalies, result['steps']), 'detector_version': DETECTOR_VERSION}}
