"""L4 simulated observations: registry sensors read engine truth through explicit noise models (spec 03).

y = quantize(clip(ideal + noise)). Noise is 1-sigma from the approved table, seeded per run and sensor
(seed 1001 namespace), so observations are reproducible. Metrics the M2 fallback solvers do not compute
(voltage, vibration, equipment temperature, soil moisture, distribution pressure) are reported as
null with quality 'missing' — never invented. Observations are synthetic, labelled simulated_observation.
"""
import hashlib
import math
from uuid import UUID, uuid5
import numpy as np
from .config import load_case
from .registry import registry, VERSION

NAMESPACE = UUID('7760d429-7d92-5ab8-b5b6-e4d56987625f')
NOISE = {  # metric: (kind, one-sigma) — approved synthetic assumptions
    'rainfall': ('reading', 0.03), 'level': ('absolute', 0.02), 'flow': ('reading', 0.01),
    'pressure': ('full_scale', 0.005), 'temperature': ('absolute', 0.3), 'irradiance': ('reading', 0.02),
    'power': ('reading', 0.005), 'loading': ('reading', 0.005),
}
FULL_SCALE = {'pressure': 100.0}
RESOLUTION = {'rainfall': 0.01, 'level': 0.01, 'flow': 0.001, 'pressure': 0.1, 'temperature': 0.1,
              'irradiance': 1.0, 'power': 1000.0, 'loading': 0.001, 'storage': 1000.0}
SIGNED = {('HG001-P3-GRD001', 'power')}  # PCC net exchange: + export, - import


def _truth(code, metric, s, dt):
    """Ideal value for (monitored asset, metric) from one engine step, or None if not simulated."""
    supply = s['supply']
    # DR-002: district meters sit downstream of the service tanks: refill stays in the tank, release passes the meter.
    metered = lambda svc: supply[svc]['conveyed_m3'] - supply[svc].get('tank_refill_m3', 0.0) + supply[svc].get('tank_release_m3', 0.0)
    zone_inflow = (metered('municipal') - supply['municipal']['leakage_m3']) / 4 + supply['municipal']['leakage_m3']
    pump_pressure = lambda i: s['pump_head_m'] if s['pump_unit_power_w'][i] > 0 else s['gross_head_m']
    table = {
        ('HG001-P1-CAT001', 'rainfall'): s['rainfall_mm'], ('HG001-P1-CAT001', 'temperature'): s['air_temperature_c'],
        ('HG001-P1-RES001', 'storage'): s['upper_storage_end_m3'], ('HG001-P1-RES001', 'level'): s['upper_level_end_m'],
        ('HG001-P1-RES001', 'flow'): s['natural_inflow_m3'] / dt,
        ('HG001-P1-RES002', 'storage'): s['lower_storage_end_m3'], ('HG001-P1-RES002', 'level'): s['lower_level_end_m'],
        ('HG001-P1-RES002', 'flow'): s['lower_arrival_m3'] / dt,
        ('HG001-P1-INT001', 'flow'): s['hydro_flow_m3_s'], ('HG001-P1-OUT001', 'flow'): supply['environment']['delivered_m3'] / dt,
        ('HG001-P2-TRB001', 'power'): s['hydro_unit_power_w'][0], ('HG001-P2-TRB002', 'power'): s['hydro_unit_power_w'][1],
        ('HG001-P2-GEN001', 'power'): s['hydro_unit_power_w'][0],
        ('HG001-P2-FPV001', 'irradiance'): s['poa_w_m2'], ('HG001-P2-FPV001', 'temperature'): s['solar_cell_temperature_c'],
        ('HG001-P2-FPV001', 'power'): s['solar_block_ac_w'][0],
        ('HG001-P2-SPP001', 'irradiance'): s['poa_w_m2'], ('HG001-P2-SPP001', 'temperature'): s['air_temperature_c'],
        ('HG001-P2-SPP001', 'power'): s['solar_ac_w'],
        ('HG001-P3-BUS001', 'power'): s['generation_used_w'],
        ('HG001-P3-TRF001', 'power'): abs(s['export_w'] - s['import_w']), ('HG001-P3-TRF001', 'loading'): s['main_transformer_loading_fraction'],
        ('HG001-P3-GRD001', 'power'): s['export_w'] - s['import_w'],
        ('HG001-P4-PMP001', 'flow'): s['pump_unit_flow_m3_s'][0], ('HG001-P4-PMP001', 'pressure'): pump_pressure(0),
        ('HG001-P4-PMP001', 'power'): s['pump_unit_power_w'][0],
        ('HG001-P4-PMP002', 'flow'): s['pump_unit_flow_m3_s'][1], ('HG001-P4-PMP002', 'pressure'): pump_pressure(1),
        ('HG001-P4-PMP002', 'power'): s['pump_unit_power_w'][1],
        ('HG001-P4-RPL001', 'flow'): s['pump_flow_m3_s'], ('HG001-P4-RPL001', 'pressure'): s['pump_head_m'] or s['gross_head_m'],
        ('HG001-P4-MZN001', 'flow'): zone_inflow / dt, ('HG001-P4-MZN001', 'power'): s['load_served_w']['residential'] / 4,
        ('HG001-P4-IND001', 'flow'): metered('industrial') / dt, ('HG001-P4-IND001', 'power'): s['load_served_w']['industrial'],
        ('HG001-P3-FDR001', 'power'): s['pump_unit_power_w'][0],
    }
    trf_out = any(e['event_type'] == 'transformer_outage' and e['target_asset_code'] == 'HG001-P3-TRF002' for e in s['active_events'])
    available = max(1, s['distribution_transformers_available'])
    consumers = sum(s['load_served_w'][c] for c in ('residential', 'commercial', 'industrial', 'agricultural'))
    table[('HG001-P3-TRF002', 'power')] = 0.0 if trf_out else consumers / available
    table[('HG001-P3-TRF002', 'loading')] = 0.0 if trf_out else s['distribution_transformer_loading_fraction']
    return table.get((code, metric))


def _rng(run_id, sensor_id):
    seed = int.from_bytes(hashlib.sha256(f'1001/telemetry/{run_id}/{sensor_id}'.encode()).digest()[:8], 'little')
    return np.random.Generator(np.random.PCG64(seed))


def _observe(metric, value, rng, case, code):
    if metric == 'storage':  # storage is derived from a level gauge through the reservoir curve
        r = case['upper'] if code.endswith('RES001') else case['lower']
        level = r['bottom_elevation_m'] + math.sqrt(max(value, 0) / r['volume_coefficient_m']) + rng.normal(0, NOISE['level'][1])
        observed = r['volume_coefficient_m'] * max(0.0, level - r['bottom_elevation_m']) ** 2
    else:
        kind, sigma = NOISE[metric]
        scale = {'reading': abs(value), 'absolute': 1.0, 'full_scale': FULL_SCALE.get(metric, 1.0)}[kind]
        observed = value + rng.normal(0, sigma * scale)
    if (code, metric) not in SIGNED and metric != 'temperature':
        observed = max(0.0, observed)
    step = RESOLUTION.get(metric)
    return round(observed / step) * step if step else observed


def observations(result):
    """Simulated readings for every registry sensor at every step (timestamp = interval end)."""
    case = load_case()
    assets, _, sensors = registry()
    code = {a['asset_id']: a['asset_code'] for a in assets}
    run_id, dt = result['simulation_run_id'], result['step_seconds']
    out = []
    for sensor in sorted(sensors, key=lambda s: s['sensor_id']):
        target = code[sensor['monitored_asset_id']]
        rng = _rng(run_id, sensor['sensor_id'])
        for s in result['steps']:
            ideal = _truth(target, sensor['metric_code'], s, dt)
            value = None if ideal is None else float(_observe(sensor['metric_code'], ideal, rng, case, target))
            out.append({
                'observation_id': str(uuid5(NAMESPACE, f"obs/{run_id}/{sensor['sensor_id']}/{s['step_index']}")),
                'sensor_id': sensor['sensor_id'], 'asset_id': sensor['monitored_asset_id'], 'asset_code': target,
                'simulation_run_id': run_id, 'scenario_id': result['scenario_id'], 'step_index': s['step_index'],
                'timestamp_utc': s['interval_end_utc'], 'metric_code': sensor['metric_code'], 'observed_value': value,
                'unit': sensor['unit'], 'quality_flag': 'missing' if value is None else 'good',
                'received_at_utc': s['interval_end_utc'], 'sequence_number': s['step_index'],
                'dataset_version': VERSION, 'provenance': 'simulated_observation', 'schema_version': '1.0.0',
            })
    return out
