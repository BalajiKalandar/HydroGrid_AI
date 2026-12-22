"""Rule-based anomaly detection on simulated observations (spec 05 MVP: thresholds, residuals, persistence).

detect() sees ONLY observations plus design configuration available at detection time (approved demand
and efficiencies). It never receives engine truth, scenario events or labels. evaluate() compares the
detections with scenario ground truth afterwards, for scoring only. No trained models; no claim of
industrial accuracy.
"""
from uuid import UUID, uuid5
from .registry import identity

DETECTOR_VERSION = 'HG001-detectors-m6-1.0.0'
NAMESPACE = UUID('7760d429-7d92-5ab8-b5b6-e4d56987625f')
PHASE = lambda code: int(code[7])


def _series(observations, code, metric):
    return {o['step_index']: o['observed_value'] for o in observations if o['asset_code'] == code and o['metric_code'] == metric}


def _windows(flags, minimum):
    """Inclusive (start, end) step ranges where flags hold for at least `minimum` consecutive steps."""
    runs, current = [], []
    for k in sorted(flags):
        if flags[k] and (not current or k == current[-1] + 1):
            current.append(k)
            continue
        if len(current) >= minimum:
            runs.append((current[0], current[-1]))
        current = [k] if flags[k] else []
    if len(current) >= minimum:
        runs.append((current[0], current[-1]))
    return runs


def _anomaly(meta, *, category, code, start, end, minimum, severity, anomaly_type, method, evidence, magnitude=None, confidence='medium'):
    t = meta['timestamps']
    return {
        'anomaly_id': str(uuid5(NAMESPACE, f"anomaly/{meta['simulation_run_id']}/{category}/{code}/{start}")),
        'simulation_run_id': meta['simulation_run_id'], 'scenario_id': meta['scenario_id'],
        'detector_version': DETECTOR_VERSION, 'category': category, 'anomaly_type': anomaly_type,
        'phase_id': PHASE(code), 'asset_code': code, 'asset_id': identity(code), 'severity': severity,
        'start_step': start, 'end_step': end, 'detected_step': start + minimum - 1,
        'onset_utc': t[start], 'detected_utc': t[start + minimum - 1], 'end_utc': t[end],
        'method': method, 'evidence': evidence, 'estimated_magnitude': magnitude, 'confidence': confidence,
        'provenance': 'calculated', 'schema_version': '1.0.0',
    }


def detect(observations, case, meta):
    """meta: simulation_run_id, scenario_id and timestamps (step -> observation time); no truth."""
    found = []
    sensor_ids = lambda code, metric: sorted({o['sensor_id'] for o in observations if o['asset_code'] == code and o['metric_code'] == metric})

    # P4 leak: district-meter inflow residual against design demand (municipal demand is a known flat profile).
    w = case['water']
    expected = w['municipal_delivered_m3_day'] / 86400 / w['municipal_zone_count'] / w['municipal_distribution_efficiency']
    threshold = max(4 * 0.01 * expected, 0.10 * expected)  # 4 sigma of 1 % meter noise, at least 10 % of design flow
    inflow = _series(observations, 'HG001-P4-MZN001', 'flow')
    flags = {k: v is not None and v - expected > threshold for k, v in inflow.items()}
    for start, end in _windows(flags, 2):
        residuals = [inflow[k] - expected for k in range(start, end + 1)]
        mean = sum(residuals) / len(residuals)
        fraction = mean / expected
        found.append(_anomaly(meta, category='leak', code='HG001-P4-MZN001', start=start, end=end, minimum=2,
            severity='major' if fraction > 0.5 else 'moderate' if fraction > 0.2 else 'minor', anomaly_type='collective',
            method='District inflow above design demand by more than max(4 sigma, 10 %) for >= 2 consecutive hours',
            evidence={'sensor_ids': sensor_ids('HG001-P4-MZN001', 'flow'), 'metric': 'flow', 'unit': 'm3/s',
                      'expected': expected, 'threshold': threshold, 'mean_residual': mean, 'peak_residual': max(residuals)},
            magnitude={'value': mean, 'unit': 'm3/s', 'label': 'estimated unaccounted flow'}, confidence='high'))

    # P2/P4 unit unavailable: every other unit pinned at its rating while this one stays idle (station saturated).
    # A single-unit station has no sibling to compare with, so the rule cannot fire there.
    n_t, n_p = int(case['hydro']['unit_count']), int(case['pump']['unit_count'])
    for units, rated in [(tuple(f'HG001-P2-TRB{i:03}' for i in range(1, n_t + 1)), case['hydro']['rated_power_w_per_unit']),
                         (tuple(f'HG001-P4-PMP{i:03}' for i in range(1, n_p + 1)), case['pump']['rated_power_w_per_unit'])]:
        power = {u: _series(observations, u, 'power') for u in units}
        for i, idle in enumerate(units):
            busy = [u for u in units if u != idle]
            if not busy:
                continue
            flags = {k: power[idle].get(k) is not None and all(power[b].get(k) is not None and power[b][k] >= 0.995 * rated for b in busy)
                     and power[idle][k] <= 0.01 * rated for k in power[idle]}
            for start, end in _windows(flags, 2):
                found.append(_anomaly(meta, category='unit_unavailable_suspected', code=idle, start=start, end=end, minimum=2,
                    severity='moderate', anomaly_type='contextual',
                    method='Twin unit at >= 99.5 % of rating while this unit is idle for >= 2 hours (capacity needed but not used)',
                    evidence={'sensor_ids': sensor_ids(idle, 'power') + sensor_ids(busy, 'power'), 'metric': 'power', 'unit': 'W',
                              'rated_w': rated, 'twin_asset': busy}))

    # P3 distribution transformer loading against the 80 % warning and 100 % continuous limit.
    loading = _series(observations, 'HG001-P3-TRF002', 'loading')
    for start, end in _windows({k: v is not None and v >= 0.8 for k, v in loading.items()}, 1):
        peak = max(loading[k] for k in range(start, end + 1))
        overload = peak >= 0.995
        found.append(_anomaly(meta, category='transformer_overload' if overload else 'transformer_loading_warning', code='HG001-P3-TRF002',
            start=start, end=end, minimum=1, severity='major' if overload else 'minor', anomaly_type='point' if start == end else 'collective',
            method='Measured loading >= 80 % warning; >= 99.5 % treated as at the continuous limit',
            evidence={'sensor_ids': sensor_ids('HG001-P3-TRF002', 'loading'), 'metric': 'loading', 'unit': 'fraction', 'peak': peak},
            confidence='high'))

    # P3 supply interruption: no exchange at the PCC and no local generation while load must exist.
    pcc = _series(observations, 'HG001-P3-GRD001', 'power')
    sources = [f'HG001-P2-TRB{i:03}' for i in range(1, n_t + 1)] + ['HG001-P2-SPP001']
    gen = {k: sum(_series(observations, c, 'power').get(k) or 0.0 for c in sources) for k in pcc}
    flags = {k: v is not None and abs(v) < 50e3 and gen[k] < 50e3 for k, v in pcc.items()}
    for start, end in _windows(flags, 1):
        found.append(_anomaly(meta, category='supply_interruption', code='HG001-P3-GRD001', start=start, end=end, minimum=1,
            severity='critical', anomaly_type='collective', method='PCC exchange and all local generation below 50 kW',
            evidence={'sensor_ids': sensor_ids('HG001-P3-GRD001', 'power'), 'metric': 'power', 'unit': 'W'}, confidence='high'))
    return sorted(found, key=lambda a: (a['start_step'], a['category'], a['asset_code']))


# ---------------------------------------------------------------- evaluation (uses ground truth; never fed back)

def _expected(event):
    t = event['target_asset_code']
    return {'pipeline_leak': [('leak', t)], 'pump_trip': [('unit_unavailable_suspected', t)],
            'turbine_trip': [('unit_unavailable_suspected', t)], 'grid_outage': [('supply_interruption', t)],
            'transformer_outage': [(c, 'HG001-P3-TRF002' if t == 'HG001-P3-TRF003' else 'HG001-P3-TRF003')
                                   for c in ('transformer_overload', 'transformer_loading_warning')]}[event['event_type']]


def evaluate(anomalies, steps):
    """Event-level precision/recall/F1 and detection delay against scenario physical events (labels)."""
    events = {}
    for s in steps:
        for e in s['active_events']:
            key = (e['event_type'], e['target_asset_code'])
            events.setdefault(key, {'event_type': key[0], 'target_asset_code': key[1], 'first_step': s['step_index']})['last_step'] = s['step_index']
    matched = set()
    for e in events.values():
        hits = [a for a in anomalies if (a['category'], a['asset_code']) in _expected(e)
                and a['start_step'] <= e['last_step'] + 1 and a['end_step'] >= e['first_step']]
        e['detected'] = bool(hits)
        e['detection_delay_h'] = min(a['detected_step'] for a in hits) - e['first_step'] if hits else None
        matched.update(a['anomaly_id'] for a in hits)
    n_events, n_det = len(events), len(anomalies)
    tp_events = sum(e['detected'] for e in events.values())
    precision = len(matched) / n_det if n_det else None
    recall = tp_events / n_events if n_events else None
    f1 = 2 * precision * recall / (precision + recall) if precision and recall else (0.0 if precision is not None and recall is not None else None)
    delays = [e['detection_delay_h'] for e in events.values() if e['detection_delay_h'] is not None]
    return {'events': list(events.values()), 'detections': n_det, 'true_positive_detections': len(matched),
            'false_positive_detections': n_det - len(matched), 'missed_events': n_events - tp_events,
            'precision': precision, 'recall': recall, 'f1': f1, 'mean_detection_delay_h': sum(delays) / len(delays) if delays else None,
            'labels_hidden_from_detectors': True, 'method': 'event-level matching by category, asset and time overlap'}
