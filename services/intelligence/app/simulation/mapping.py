"""Solver mapping: engine elements -> registry asset codes, and canonical metric records for persistence.

Aggregation-only facilities (CAT001, HPS001, SPP001, RPS001) are never mapped, so no flow is
counted on both a parent and its children.
"""
from datetime import datetime, timedelta
from ..registry import identity

SOLVER_MAPPING = {
    'upper_reservoir': 'HG001-P1-RES001', 'lower_reservoir': 'HG001-P1-RES002', 'penstock': 'HG001-P1-PST001',
    'upper_spillway': 'HG001-P1-SPW001', 'lower_spillway': 'HG001-P1-SPW002', 'environmental_outlet': 'HG001-P1-OUT001',
    # Up to four hydro units and return pumps (topology T2); only the units a case has are ever mapped.
    **{f'turbine_{i}': f'HG001-P2-TRB{i:03}' for i in range(1, 5)},
    **{f'generator_{i}': f'HG001-P2-GEN{i:03}' for i in range(1, 5)},
    **{f'solar_block_{i}': f'HG001-P2-FPV{i:03}' for i in range(1, 11)},
    'pcc': 'HG001-P3-GRD001', 'pooling_bus': 'HG001-P3-BUS001', 'main_transformer': 'HG001-P3-TRF001',
    'distribution_transformer_1': 'HG001-P3-TRF002', 'distribution_transformer_2': 'HG001-P3-TRF003',
    **{f'return_pump_{i}': f'HG001-P4-PMP{i:03}' for i in range(1, 5)}, 'return_pipeline': 'HG001-P4-RPL001',
    'municipal_treatment': 'HG001-P4-WTP001', 'industrial_treatment': 'HG001-P4-ITP001',
    'municipal_wastewater': 'HG001-P4-STP001', 'industrial_wastewater': 'HG001-P4-ETP001',
    'industrial_consumers': 'HG001-P4-IND001',
    **{f'municipal_zone_{i}': f'HG001-P4-MZN{i:03}' for i in range(1, 5)},
    **{f'agricultural_zone_{i}': f'HG001-P4-AZN{i:03}' for i in range(1, 6)},
}


def metric_records(result):
    """Representative canonical MetricRecord dicts (v1 contract) for the API to persist in M3."""
    base = {'schema_version': '1.0.0', 'dataset_version': result['dataset_version'], 'case_id': result['case_id'],
            'scenario_id': result['scenario_id'], 'simulation_run_id': result['simulation_run_id'],
            'provenance': 'calculated', 'quality_flag': 'good'}
    out = []

    def add(element, step, timestamp, metric, value, unit):
        out.append({**base, 'asset_id': identity(SOLVER_MAPPING[element]), 'step_index': step,
                    'timestamp_utc': timestamp, 'metric_code': metric, 'value': float(value), 'unit': unit})

    for s in result['steps']:
        k, start, end = s['step_index'], s['timestamp_utc'], s['interval_end_utc']
        add('upper_reservoir', k, end, 'storage_volume_end', s['upper_storage_end_m3'], 'm3')
        add('lower_reservoir', k, end, 'storage_volume_end', s['lower_storage_end_m3'], 'm3')
        for i, p in enumerate(s['hydro_unit_power_w'], 1):
            add(f'generator_{i}', k, start, 'active_power_mean', p, 'W')
        for i, p in enumerate(s['pump_unit_power_w'], 1):
            add(f'return_pump_{i}', k, start, 'active_power_mean', p, 'W')
        for i, p in enumerate(s['solar_block_ac_w'], 1):
            add(f'solar_block_{i}', k, start, 'active_power_mean', p, 'W')
        add('pcc', k, start, 'net_export_power_mean', s['export_w'] - s['import_w'], 'W')
        add('return_pipeline', k, start, 'flow_mean', s['pump_flow_m3_s'], 'm3/s')
        add('environmental_outlet', k, start, 'release_volume', s['supply']['environment']['delivered_m3'], 'm3')
        for i in range(1, 5):
            add(f'municipal_zone_{i}', k, start, 'water_delivered', s['supply']['municipal']['delivered_m3'] / 4, 'm3')
        add('municipal_zone_1', k, start, 'leakage_volume', s['supply']['municipal']['leakage_m3'], 'm3')
    return out


def interval_end(timestamp_utc, dt_s):
    t = datetime.fromisoformat(timestamp_utc.replace('Z', '+00:00')) + timedelta(seconds=dt_s)
    return t.strftime('%Y-%m-%dT%H:%M:%SZ')
