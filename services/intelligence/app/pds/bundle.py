"""HG-PDS kit ⇄ engine bundle.

compile_kit(): normalised kit datasets → engine bundle (the same files as data/synthetic, plus registry.json),
  with L4–L6 findings and the list of engine parameters that still need an explicitly approved assumption.
  Every site value comes from uploaded data or an approved assumption; HG-001 site values appear only as labelled
  *suggestions* on unresolved assumptions. Method settings (dispatch rules and lookahead, telemetry, solver blocks,
  weather model multipliers) are shared engine defaults taken from the HG-001 configuration, not site data.

export_hg001(): the built-in HG-001 configuration written as an HG-PDS kit (D3). Values with no kit column are
  written to assumptions.json, so compile_kit(export_hg001()) reproduces HG-001's engine inputs (HG-002 test).

Supported topology is T1 (catalogue.TOPOLOGY_LIMITS); other configurations are rejected by L6, never adapted.
"""
import json
import math
import re
from copy import deepcopy
from uuid import NAMESPACE_URL, uuid5

import numpy as np

from ..config import DATA, canonical_sha256
from .catalogue import BY_PATH, SCHEMA_VERSION, TOPOLOGY_LIMITS
from .parse import finding

ENGINE_FILES = ['case.json', 'geography.json', 'config/demand.json', 'config/dispatch.json', 'config/electrical_network.json',
                'config/hydrology.json', 'config/scenarios.json', 'config/telemetry.json', 'config/water_network.json',
                'config/weather.json']
EVENT_SLOT_PREFIX = {'turbine_trip': 'TRB', 'pump_trip': 'PMP', 'grid_outage': 'GRD', 'transformer_outage': 'TRF',
                     'pipeline_leak': 'MZN'}
PUMPING_CATEGORIES = ('return_pump', 'water_distribution_pumping', 'irrigation_pumping')
PROFILED = ('residential', 'commercial', 'industrial', 'agricultural', 'station_auxiliary', 'water_infrastructure')


def read_hg001(name):
    return json.loads((DATA / name).read_text(encoding='utf-8'))


def hg001_bundle():
    """Built-in engine inputs (read directly from data/synthetic, never through a project scope)."""
    return {name: read_hg001(name) for name in ENGINE_FILES}


def get_path(doc, dotted):
    cur = doc
    for part in dotted.split('.'):
        if isinstance(cur, list):
            part = int(part)
        elif not isinstance(cur, dict) or part not in cur:
            return None
        cur = cur[part]
    return cur


def set_path(doc, dotted, value):
    parts = dotted.split('.')
    cur = doc
    for part in parts[:-1]:
        if isinstance(cur, list):
            cur = cur[int(part)]
        else:
            cur = cur.setdefault(part, {})
    if isinstance(cur, list):
        cur[int(parts[-1])] = value
    else:
        cur[parts[-1]] = value


def nulls(doc, prefix=''):
    """Dotted paths of every None leaf (parameters still unresolved)."""
    out = []
    if isinstance(doc, dict):
        for k, v in doc.items():
            out += nulls(v, f'{prefix}.{k}' if prefix else k)
    elif isinstance(doc, list):
        for i, v in enumerate(doc):
            out += nulls(v, f'{prefix}.{i}')
    elif doc is None:
        out.append(prefix)
    return out


OPTIONAL_NULLS = {'case.json': {'upper.flood_elevation_m', 'upper.crest_elevation_m', 'lower.flood_elevation_m',
                                'lower.crest_elevation_m'}, 'geography.json': {'ellipsoid_offset_m'}}


# =============================================================================================================
# Geometry helpers
# =============================================================================================================
def _transformer(src, dst):
    from pyproj import Transformer
    return Transformer.from_crs(src, dst, always_xy=True)


def _geom_map(geom, fn):
    t = geom['type']
    c = geom['coordinates']
    if t == 'Point':
        return {'type': t, 'coordinates': list(fn(*c[:2]))}
    if t == 'LineString':
        return {'type': t, 'coordinates': [list(fn(*p[:2])) for p in c]}
    if t == 'Polygon':
        return {'type': t, 'coordinates': [[list(fn(*p[:2])) for p in ring] for ring in c]}
    if t == 'MultiPolygon':
        return {'type': t, 'coordinates': [[[list(fn(*p[:2])) for p in ring] for ring in poly] for poly in c]}
    if t == 'MultiLineString':
        return {'type': t, 'coordinates': [[list(fn(*p[:2])) for p in line] for line in c]}
    raise ValueError(f'Unsupported geometry {t}')


def _round_geom(geom, nd):
    return _geom_map(geom, lambda x, y: (round(x, nd), round(y, nd)))


# =============================================================================================================
# Export HG-001 → HG-PDS kit (D3)
# =============================================================================================================
TYPE_BY_PREFIX = {'RES': 'reservoir', 'CAT': 'catchment', 'SCT': 'catchment', 'DAM': 'dam', 'SPW': 'spillway',
                  'INT': 'intake', 'PST': 'penstock', 'OUT': 'outlet', 'HPS': 'hydropower_plant', 'TRB': 'turbine',
                  'GEN': 'generator', 'SPP': 'solar_plant', 'FPV': 'solar_block', 'SUB': 'substation', 'BUS': 'bus',
                  'TRF': 'transformer', 'GRD': 'grid_connection', 'FDR': 'feeder', 'RPS': 'pump_station',
                  'RPL': 'pipeline', 'PMP': 'pump', 'WTP': 'treatment_plant', 'ITP': 'treatment_plant',
                  'STP': 'treatment_plant', 'ETP': 'treatment_plant', 'SRV': 'service_tank', 'MZN': 'demand_zone',
                  'IND': 'demand_zone', 'AZN': 'demand_zone', 'MST': 'monitoring_station', 'WST': 'monitoring_station'}
CONN_TYPE = {'hydraulic_connects': 'hydraulic', 'electrical_connects': 'electrical', 'mechanical_connects': 'mechanical',
             'monitors': 'monitoring', 'contains': 'containment'}


def _registry_hg001():
    from ..registry import _hg001_registry
    return _hg001_registry()


def export_hg001():
    """→ {kit path: rows (list of dicts) | JSON document | bytes}. Deterministic."""
    from ..geography import E0, N0, raster
    from ..forcing import weather
    from ..phases.grid import network as p3
    b = hg001_bundle()
    case, geo, wn, en = b['case.json'], b['geography.json'], b['config/water_network.json'], b['config/electrical_network.json']
    hyd, wcfg, dem, disp, scn = (b['config/hydrology.json'], b['config/weather.json'], b['config/demand.json'],
                                 b['config/dispatch.json'], b['config/scenarios.json'])
    crs = geo['horizontal_crs']
    to_ll = _transformer(crs, 'EPSG:4326')
    assets, edges, sensors = _registry_hg001()
    by_uuid = {a['asset_id']: a for a in assets}
    code = lambda uuid: by_uuid[uuid]['asset_code']
    short = lambda c: c.split('-')[-1]
    kit = {}
    ll = lambda g: _round_geom(_geom_map(g, lambda x, y: to_ll.transform(x, y)), 7)

    def centroid_ll(a):
        from shapely.geometry import shape
        c = shape(a['geometry']).centroid
        lon, lat = to_ll.transform(c.x, c.y)
        return round(lon, 7), round(lat, 7)

    rows = []
    for a in assets:
        lon, lat = centroid_ll(a)
        rows.append({'asset_id': a['asset_code'], 'asset_name': a['name'], 'asset_type': TYPE_BY_PREFIX[short(a['asset_code'])[:3]],
                     'phase_id': a['phase_id'], 'parent_asset_id': code(a['parent_asset_id']) if a['parent_asset_id'] else None,
                     'longitude_deg': lon, 'latitude_deg': lat, 'elevation_m': round(a['elevation_m'], 3),
                     'operational_status': 'in_service', 'data_provenance': 'synthetic'})
    kit['00_common/assets.csv'] = rows
    kit['00_common/connections.csv'] = [
        {'connection_id': f'C{i + 1:04}', 'from_asset_id': code(e['source_asset_id']), 'to_asset_id': code(e['target_asset_id']),
         'connection_type': CONN_TYPE[e['connection_type']], 'relationship': e['connection_type'], 'direction': 'directed',
         'network_asset_id': None} for i, e in enumerate(edges)]
    ex, ey = geo['engineering_extent_m']
    ring = [(E0 - ex / 2, N0 - ey / 2), (E0 + ex / 2, N0 - ey / 2), (E0 + ex / 2, N0 + ey / 2), (E0 - ex / 2, N0 + ey / 2)]
    ring.append(ring[0])
    kit['00_common/study_area.geojson'] = {'type': 'FeatureCollection', 'features': [{'type': 'Feature', 'properties': {'name': 'HG-001 engineering extent'},
                                           'geometry': ll({'type': 'Polygon', 'coordinates': [ring]})}]}
    st = {s['station_asset_id'] for s in sensors}
    kit['00_common/sensors.csv'] = [{'sensor_id': f"{code(s['station_asset_id'])}/{s['metric_code']}", 'asset_id': code(s['monitored_asset_id']),
                                     'station_id': code(s['station_asset_id']), 'metric': s['metric_code'], 'unit': s['unit'],
                                     'sampling_interval_s': s['sampling_interval_s'], 'expected_min': None, 'expected_max': None,
                                     'data_provenance': 'synthetic'} for s in sensors]
    del st
    # ---- watershed --------------------------------------------------------------------------------------
    import tempfile
    from pathlib import Path
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / 'dem.tif'
        raster(p, geo['regional_extent_m'][0], geo['dem_resolution_m'])
        kit['01_watershed/dem.tif'] = p.read_bytes()
    sct = sorted((a for a in assets if short(a['asset_code']).startswith('SCT')), key=lambda a: a['asset_code'])
    kit['01_watershed/catchments.geojson'] = {'type': 'FeatureCollection', 'features': [
        {'type': 'Feature', 'properties': {'catchment_id': a['asset_code'], 'name': a['name']}, 'geometry': ll(a['geometry'])} for a in sct]}
    areas = geo['subcatchment_area_targets_m2']
    kit['01_watershed/catchment_parameters.csv'] = [
        {'catchment_id': a['asset_code'], 'area_m2': areas[i], 'runoff_coefficient': None, 'soil_capacity_mm': hyd['soil_capacity_mm'],
         'infiltration_rate_mm_h': hyd['infiltration_rate_mm_h'], 'surface_response_hours': hyd['surface_response_hours'],
         'groundwater_recession_days': hyd['groundwater_recession_days'],
         'groundwater_percolation_fraction_per_day': hyd['groundwater_percolation_fraction_per_day'],
         'deep_loss_fraction_per_day': hyd['deep_loss_fraction_per_day']} for i, a in enumerate(sct)]
    w = weather(wcfg['year'])
    f = np.array(wcfg['subcatchment_rain_factors'], dtype=float)
    f = f / np.average(f, weights=np.array(areas, dtype=float))
    wrows = []
    for r in w.itertuples(index=False):
        for i, a in enumerate(sct):
            wrows.append({'timestamp_utc': r.timestamp_utc, 'catchment_id': a['asset_code'], 'rainfall_mm': float(r.rainfall_mm * f[i]),
                          'air_temperature_c': float(r.temperature_c), 'relative_humidity_pct': float(r.relative_humidity_fraction * 100),
                          'wind_speed_m_s': float(r.wind_m_s), 'evaporation_mm': float(r.reference_et_mm)})
    kit['01_watershed/weather.csv'] = wrows
    res = []
    for role, key, slot in (('upper', 'upper', 'RES001'), ('lower', 'lower', 'RES002')):
        r = case[key]
        res.append({'asset_id': f'HG001-P1-{slot}', 'reservoir_role': role, 'capacity_m3': r['full_storage_m3'], 'min_storage_m3': r['min_storage_m3'],
                    'initial_storage_m3': r['initial_storage_m3'], 'crest_elevation_m': r['crest_elevation_m'], 'max_spillway_flow_m3_s': None,
                    'environmental_release_m3_s': case['water']['environmental_flow_m3_s'] if role == 'lower' else 0.0,
                    'normal_min_storage_m3': r['normal_min_m3'], 'normal_max_storage_m3': r['normal_max_m3'],
                    'pumping_cutoff_storage_m3': r['pumping_cutoff_m3'], 'flood_elevation_m': r['flood_elevation_m']})
    kit['01_watershed/reservoirs.csv'] = res
    curves = []
    for key, slot in (('upper', 'RES001'), ('lower', 'RES002')):
        r = case[key]
        for i in range(21):
            s = r['full_storage_m3'] * i / 20
            h = r['bottom_elevation_m'] + math.sqrt(s / r['volume_coefficient_m'])
            curves.append({'reservoir_id': f'HG001-P1-{slot}', 'elevation_m': h, 'area_m2': 2 * r['volume_coefficient_m'] * (h - r['bottom_elevation_m']),
                           'storage_m3': s})
    kit['01_watershed/reservoir_curves.csv'] = curves
    # ---- generation -------------------------------------------------------------------------------------
    hy, so, pu = case['hydro'], case['solar'], case['pump']
    kit['02_generation/hydropower_plants.csv'] = [{'asset_id': 'HG001-P2-HPS001', 'upper_reservoir_id': 'HG001-P1-RES001',
                                                   'lower_reservoir_id': 'HG001-P1-RES002', 'bus_id': 'BUS001',
                                                   'installed_capacity_w': hy['unit_count'] * hy['rated_power_w_per_unit']}]
    kit['02_generation/turbines.csv'] = [{'asset_id': f'HG001-P2-TRB{i + 1:03}', 'plant_id': 'HG001-P2-HPS001', 'turbine_type': 'francis',
                                          'rated_power_w': hy['rated_power_w_per_unit'], 'rated_head_m': hy['nominal_net_head_m'],
                                          'min_head_m': hy['min_operating_head_m'], 'max_head_m': hy['max_operating_head_m'],
                                          'rated_flow_m3_s': hy['max_flow_m3_s_per_unit'], 'min_flow_m3_s': hy['min_flow_m3_s_per_unit'],
                                          'max_flow_m3_s': hy['max_flow_m3_s_per_unit'], 'efficiency_fraction': hy['turbine_efficiency'],
                                          'generator_efficiency_fraction': hy['generator_efficiency']} for i in range(int(hy['unit_count']))]
    pst = next(a for a in assets if a['asset_code'] == 'HG001-P1-PST001')
    from shapely.geometry import shape
    kit['02_generation/penstocks.csv'] = [{'asset_id': 'HG001-P1-PST001', 'from_asset_id': 'HG001-P1-INT001', 'to_asset_id': 'HG001-P2-HPS001',
                                           'length_m': round(shape(pst['geometry']).length, 1), 'diameter_m': None,
                                           'head_loss_m_at_reference': hy['loss_reference_m'], 'reference_flow_m3_s': hy['loss_reference_flow_m3_s']}]
    kit['02_generation/penstocks.geojson'] = {'type': 'FeatureCollection', 'features': [{'type': 'Feature', 'properties': {'asset_id': pst['asset_code']},
                                                                                          'geometry': ll(pst['geometry'])}]}
    fpv = sorted((a for a in assets if short(a['asset_code']).startswith('FPV')), key=lambda a: a['asset_code'])
    n = int(so['block_count'])
    kit['02_generation/solar_blocks.geojson'] = {'type': 'FeatureCollection', 'features': [
        {'type': 'Feature', 'properties': {'asset_id': a['asset_code']}, 'geometry': ll(a['geometry'])} for a in fpv]}
    kit['02_generation/solar_modules.csv'] = [{'solar_block_id': a['asset_code'], 'module_type': 'synthetic bifacial 625 W',
                                               'module_count': int(so['module_count'] / n), 'module_rated_power_w': so['module_power_w'],
                                               'temperature_coefficient_per_c': so['temperature_coefficient_per_c'], 'tilt_deg': so['tilt_deg'],
                                               'azimuth_deg': so['azimuth_deg']} for a in fpv]
    kit['02_generation/inverters.csv'] = [{'asset_id': f'INV{i + 1:03}', 'solar_block_id': a['asset_code'], 'ac_rating_w': so['ac_capacity_w'] / n,
                                           'efficiency_fraction': so['inverter_efficiency'], 'bus_id': 'BUS001'} for i, a in enumerate(fpv)]
    kit['02_generation/solar_weather.csv'] = [{'timestamp_utc': r.timestamp_utc, 'ghi_w_m2': float(r.ghi_w_m2),
                                               'air_temperature_c': float(r.temperature_c), 'wind_speed_m_s': float(r.wind_m_s)}
                                              for r in w.itertuples(index=False)]
    # ---- electrical -------------------------------------------------------------------------------------
    role = {'GRD001': 'grid', 'BUS001': 'pooling', 'BUS002': 'regional'}
    kit['03_electrical/buses.csv'] = [{'asset_id': x['id'], 'nominal_voltage_v': x['vn_kv'] * 1000, 'bus_role': role.get(x['id'], 'distribution')}
                                      for x in en['buses']] + \
                                     [{'asset_id': x['id'], 'nominal_voltage_v': x['vn_kv'] * 1000, 'bus_role': 'terminal'} for x in en['transformer_hv_terminals']]
    kit['03_electrical/transformers.csv'] = [{'asset_id': f"HG001-P3-{t['id']}", 'hv_bus_id': t['hv_bus'], 'lv_bus_id': t['lv_bus'],
                                              'transformer_role': 'main' if t['id'] == 'TRF001' else 'distribution',
                                              'rated_capacity_va': t['sn_mva'] * 1e6, 'hv_voltage_v': t['vn_hv_kv'] * 1000, 'lv_voltage_v': t['vn_lv_kv'] * 1000,
                                              'impedance_pct': t['vk_percent'], 'resistance_pct': t['vkr_percent'], 'no_load_loss_w': t['pfe_kw'] * 1000,
                                              'no_load_current_pct': t['i0_percent'], 'normal_status': 'in_service'} for t in en['transformers']]
    kit['03_electrical/transmission_lines.csv'] = [{'asset_id': x['id'], 'from_bus_id': x['from_bus'], 'to_bus_id': x['to_bus'],
                                                    'length_m': x['length_km'] * 1000, 'resistance_ohm_per_km': x['r_ohm_per_km'],
                                                    'reactance_ohm_per_km': x['x_ohm_per_km'], 'capacitance_nf_per_km': x['c_nf_per_km'],
                                                    'max_current_a': x['max_i_ka'] * 1000} for x in en['lines']]
    loads, demand_rows = [], []
    for cat, spec in en['loads'].items():
        for bus, share in spec['split'].items():
            lid = f'LOAD-{cat}-{bus}'
            prof = dem['categories'].get(cat)
            loads.append({'asset_id': lid, 'bus_id': bus, 'category': cat,
                          'average_active_power_w': prof['average_w'] * share if prof else None,
                          'peak_active_power_w': prof['peak_w'] * share if prof else None,
                          'peak_hour_local': disp['demand_peak_hour_ist'][cat] if prof else None,
                          'power_factor': spec['power_factor'], 'priority': None})
            if prof:
                for h in range(24):
                    demand_rows.append({'timestamp_utc': f'2025-01-01T{h:02}:00:00Z', 'load_id': lid,
                                        'active_power_w': p3.profile_w(prof, (h + 6.0) % 24, disp['demand_peak_hour_ist'][cat]) * share,
                                        'reactive_power_var': None})
    kit['03_electrical/electrical_loads.csv'] = loads
    kit['03_electrical/electrical_demand.csv'] = demand_rows
    g = case['grid']
    kit['03_electrical/grid_connection.json'] = {'asset_id': 'HG001-P3-GRD001', 'bus_id': 'GRD001', 'import_limit_w': g['import_limit_w'],
                                                 'export_limit_w': g['export_limit_w'], 'frequency_hz': g['frequency_hz'],
                                                 'power_factor_target': g['power_factor_target'], 'voltage_min_pu': g['voltage_min_pu'],
                                                 'voltage_max_pu': g['voltage_max_pu'], 'loading_warning_fraction': g['loading_warning_fraction'],
                                                 'loading_limit_fraction': g['loading_limit_fraction']}
    # ---- water ------------------------------------------------------------------------------------------
    wa = case['water']
    served = lambda s: f'HG001-P4-{s}' if s[:3] in ('WTP', 'ITP', 'SRV', 'MZN', 'IND', 'AZN') else f'HG001-P1-{s}'
    nodes, pipes = [], []
    tr = wn['transmission']
    for sid, s in tr['sources'].items():
        nodes.append({'asset_id': sid, 'elevation_m': s['elevation_m'], 'node_role': 'reservoir_source' if s['head'] == 'lower_reservoir_stage' else 'clearwell',
                      'served_asset_id': served(sid.split('_')[0]), 'required_residual_pressure_m': None, 'fixed_head_m': s.get('head_m')})
    for did, d in tr['destinations'].items():
        slot = did.split('_')[0]
        nrole = 'treatment_inlet' if slot[:3] in ('WTP', 'ITP') else 'tank_inlet' if slot.startswith('SRV') else 'irrigation_offtake'
        nodes.append({'asset_id': did, 'elevation_m': d['elevation_m'], 'node_role': nrole, 'served_asset_id': served(slot),
                      'required_residual_pressure_m': d['required_residual_m'], 'fixed_head_m': None})
        pipes.append({'asset_id': f"{d['source']}-{did}", 'from_node_id': d['source'], 'to_node_id': did, 'length_m': d['length_m'],
                      'diameter_m': d['diameter_m'], 'roughness_model': 'hazen_williams', 'roughness_coefficient': d['hazen_williams_c'],
                      'minor_loss_coefficient': None, 'normal_status': 'in_service'})
    di = wn['distribution']
    for tid, t in di['tanks'].items():
        nodes.append({'asset_id': tid, 'elevation_m': t['elevation_m'], 'node_role': 'tank', 'served_asset_id': served(tid),
                      'required_residual_pressure_m': None, 'fixed_head_m': None})
    for zid, z in di['service_nodes'].items():
        nodes.append({'asset_id': zid, 'elevation_m': z['elevation_m'], 'node_role': 'demand', 'served_asset_id': served(zid),
                      'required_residual_pressure_m': None, 'fixed_head_m': None})
    for p in di['pipes']:
        pipes.append({'asset_id': p['id'], 'from_node_id': p['from'], 'to_node_id': p['to'], 'length_m': p['length_m'], 'diameter_m': p['diameter_m'],
                      'roughness_model': 'hazen_williams', 'roughness_coefficient': p['hazen_williams_c'], 'minor_loss_coefficient': None,
                      'normal_status': 'in_service'})
    kit['04_water_distribution/water_nodes.csv'] = nodes
    kit['04_water_distribution/pipes.csv'] = pipes
    rpl = next(a for a in assets if a['asset_code'] == 'HG001-P4-RPL001')
    kit['04_water_distribution/pipelines.geojson'] = {'type': 'FeatureCollection', 'features': [
        {'type': 'Feature', 'properties': {'asset_id': rpl['asset_code']}, 'geometry': ll(rpl['geometry'])}]}
    kit['04_water_distribution/pumps.csv'] = [{'asset_id': f'HG001-P4-PMP{i + 1:03}', 'from_node_id': None, 'to_node_id': None, 'pump_category': 'return',
                                               'rated_power_w': pu['rated_power_w_per_unit'], 'rated_head_m': pu['nominal_head_m'],
                                               'rated_flow_m3_s': pu['max_flow_m3_s_per_unit'], 'max_flow_m3_s': pu['max_flow_m3_s_per_unit'],
                                               'efficiency_fraction': pu['pump_efficiency'], 'motor_efficiency_fraction': pu['motor_efficiency'],
                                               'drive_efficiency_fraction': pu['drive_efficiency'], 'normal_status': 'in_service'}
                                              for i in range(int(pu['unit_count']))]
    cap = {a['asset_code']: a['design_parameters'].get('capacity_m3_day') for a in assets}
    kit['04_water_distribution/treatment_plants.csv'] = [
        {'asset_id': 'HG001-P4-WTP001', 'plant_role': 'municipal_water', 'capacity_m3_day': cap['HG001-P4-WTP001'], 'specific_energy_wh_m3': None,
         'recovery_fraction': wa['treatment_recovery_fraction'], 'design_output_m3_day': wa['municipal_treatment_output_m3_day']},
        {'asset_id': 'HG001-P4-ITP001', 'plant_role': 'industrial_water', 'capacity_m3_day': cap['HG001-P4-ITP001'], 'specific_energy_wh_m3': None,
         'recovery_fraction': wa['treatment_recovery_fraction'], 'design_output_m3_day': wa['industrial_treatment_output_m3_day']},
        {'asset_id': 'HG001-P4-STP001', 'plant_role': 'municipal_wastewater', 'capacity_m3_day': wa['stp_input_capacity_m3_day'],
         'specific_energy_wh_m3': None, 'recovery_fraction': None, 'design_output_m3_day': None},
        {'asset_id': 'HG001-P4-ETP001', 'plant_role': 'industrial_wastewater', 'capacity_m3_day': wa['etp_input_capacity_m3_day'],
         'specific_energy_wh_m3': None, 'recovery_fraction': None, 'design_output_m3_day': None}]
    ss = wn['service_storage']
    tanks = []
    for svc in ('municipal', 'industrial'):
        spec = ss[svc]
        per = spec['capacity_m3'] / len(spec['tanks'])
        for i, tid in enumerate(spec['tanks']):
            zone = 'IND001' if svc == 'industrial' else f'MZN{i + 1:03}'
            tanks.append({'asset_id': served(tid), 'service': svc, 'elevation_m': di['tanks'][tid]['elevation_m'], 'capacity_m3': per,
                          'initial_volume_m3': per * spec['initial_fraction'], 'zone_id': served(zone), 'operating_head_m': di['tanks'][tid]['head_m'],
                          'target_fraction': spec['target_fraction'], 'reserve_fraction': spec['reserve_fraction']})
    kit['04_water_distribution/service_tanks.csv'] = tanks
    zones = []
    for i in range(int(wa['municipal_zone_count'])):
        zones.append({'asset_id': f'HG001-P4-MZN{i + 1:03}', 'demand_category': 'municipal', 'population': int(wa['population'] / wa['municipal_zone_count']),
                      'households': int(wa['households'] / wa['municipal_zone_count']), 'facility_count': None, 'area_m2': None,
                      'distribution_efficiency_fraction': wa['municipal_distribution_efficiency']})
    zones.append({'asset_id': 'HG001-P4-IND001', 'demand_category': 'industrial', 'population': None, 'households': None,
                  'facility_count': int(wa['industry_count']), 'area_m2': None, 'distribution_efficiency_fraction': wa['industrial_distribution_efficiency']})
    for i in range(int(wa['agricultural_zone_count'])):
        zones.append({'asset_id': f'HG001-P4-AZN{i + 1:03}', 'demand_category': 'agricultural', 'population': None, 'households': None,
                      'facility_count': None, 'area_m2': wa['agricultural_area_m2'] / wa['agricultural_zone_count'],
                      'distribution_efficiency_fraction': wa['irrigation_efficiency']})
    kit['04_water_distribution/demand_zones.csv'] = zones
    wd = []
    per_zone = {'municipal': wa['municipal_delivered_m3_day'] / 86400 / wa['municipal_zone_count'],
                'industrial': wa['industrial_delivered_m3_day'] / 86400,
                'agricultural': wa['agricultural_delivered_m3_year'] / (365 * 86400) / wa['agricultural_zone_count']}
    for z in zones:
        for h in range(24):
            wd.append({'timestamp_utc': f'2025-01-01T{h:02}:00:00Z', 'demand_node_id': z['asset_id'], 'demand_category': z['demand_category'],
                       'demand_m3_s': per_zone[z['demand_category']]})
    kit['04_water_distribution/water_demand.csv'] = wd
    azn = sorted((a for a in assets if short(a['asset_code']).startswith('AZN')), key=lambda a: a['asset_code'])
    kit['04_water_distribution/irrigation_zones.geojson'] = {'type': 'FeatureCollection', 'features': [
        {'type': 'Feature', 'properties': {'asset_id': a['asset_code']}, 'geometry': ll(a['geometry'])} for a in azn]}
    kit['04_water_distribution/return_pumping.json'] = {'pump_ids': [f'HG001-P4-PMP{i + 1:03}' for i in range(int(pu['unit_count']))],
                                                        'pipeline_id': 'HG001-P4-RPL001', 'from_reservoir_id': 'HG001-P1-RES002',
                                                        'to_reservoir_id': 'HG001-P1-RES001', 'nominal_head_m': pu['nominal_head_m'],
                                                        'head_loss_m_at_reference': pu['loss_reference_m'], 'reference_flow_m3_s': pu['loss_reference_flow_m3_s'],
                                                        'delay_steps': int(pu['return_delay_steps']), 'min_head_m': pu['min_operating_head_m'],
                                                        'max_head_m': pu['max_operating_head_m']}
    # ---- simulation -------------------------------------------------------------------------------------
    kit['08_simulation/simulation_config.json'] = {'default_start_utc': '2025-06-01T00:00:00Z', 'default_duration_hours': 24,
                                                   'inflow_source': 'calculated', 'ac_load_flow': False, 'hydraulic_network': False,
                                                   'seed': case['seed'], 'weather_year': wcfg['year']}
    kit['08_simulation/initial_conditions.json'] = {'upper_storage_m3': case['upper']['initial_storage_m3'],
                                                    'lower_storage_m3': case['lower']['initial_storage_m3'],
                                                    'tank_initial_fraction': ss['municipal']['initial_fraction']}
    kit['08_simulation/dispatch_config.json'] = {'default_mode': 'hybrid', 'load_shed_order': disp['load_shed_order'],
                                                 'hybrid_storage_band_m3': disp['hybrid']['storage_band_m3'],
                                                 'hybrid_pump_fraction_at_target': disp['hybrid']['pump_fraction_at_target'],
                                                 'seasonal_upper_target_m3': case['seasonal_upper_target_m3']}
    events, scenarios = [], []
    phase_of = {'TRB': 2, 'PMP': 4, 'GRD': 3, 'TRF': 3, 'MZN': 4}
    for s in scn['scenarios']:
        for j, e in enumerate(s['physical_events']):
            events.append({'event_id': f"{s['scenario_id']}-E{j + 1}", 'scenario_id': s['scenario_id'], 'event_type': e['event_type'],
                           'target_asset_id': e['target_asset_code'], 'start_hour': e['start_offset_h'], 'duration_hours': e['duration_h'],
                           'leak_m3_s': e['parameters'].get('leak_m3_s')})
        scenarios.append({k: v for k, v in s.items() if k != 'physical_events'})
    del phase_of
    kit['08_simulation/scenarios.json'] = scenarios
    kit['08_simulation/events.csv'] = events
    kit['manifest.json'] = {'schema_version': SCHEMA_VERSION, 'project_code': 'HG-001', 'project_name': 'HydroGrid HG-001 synthetic demonstration',
                            'data_mode': 'synthetic', 'timezone': geo['display_timezone'], 'geographic_crs': 'EPSG:4326',
                            'engineering_crs': crs, 'vertical_datum': geo['vertical_datum_id'], 'enabled_phases': [1, 2, 3, 4],
                            'simulation_step_seconds': case['step_seconds'], 'anchor_lon_lat': geo['anchor_lon_lat'],
                            'source': 'Exported from the built-in HG-001 configuration (data/synthetic); synthetic, not surveyed or calibrated.'}
    # Values with no kit column → assumptions.json (the HG-001 provisional values, which the importer must approve).
    compiled = compile_kit(_as_datasets(kit), project_code='HG-001', approvals={})
    kit['00_common/assumptions.json'] = [
        {'parameter': a['parameter'], 'value': a['suggested_value'], 'unit': a.get('unit') or '-',
         'justification': 'HG-001 approved provisional value (exported); re-approve on import', 'approved': False, 'version': '1'}
        for a in compiled['required_assumptions']]
    kit['README.md'] = _readme('HG-001', 'Exported from the built-in HG-001 synthetic demonstration.')
    return kit


def _readme(code, note):
    return (f'# HydroGrid Project Data Kit — {code}\n\nHG-PDS v{SCHEMA_VERSION}. {note}\n\n'
            'All values are synthetic unless a dataset declares otherwise. Timestamps are UTC; units are SI '
            '(see the data dictionary). Upload this folder as a ZIP in Project Studio → Data Workspace.\n').encode()


def _as_datasets(kit):
    """Kit (export form) → parsed-dataset form used by compile_kit."""
    out = {}
    for path, v in kit.items():
        spec = BY_PATH.get(path)
        if spec is None or path == 'README.md':
            continue
        if spec['format'] == 'table':
            out[path] = {'records': v}
        elif spec['format'] == 'geotiff':
            from .parse import read_raster
            out[path] = {'meta': read_raster(v, path)[0]}
        else:
            out[path] = {'document': v}
    return out


# =============================================================================================================
# Compile kit → engine bundle
# =============================================================================================================
class Ctx:
    def __init__(self, datasets):
        self.d = datasets
        self.findings = []

    def rows(self, path):
        e = self.d.get(path)
        return list(e.get('records') or []) if e else []

    def doc(self, path):
        e = self.d.get(path)
        return e.get('document') if e else None

    def err(self, layer, msg, dataset=None, field=None, action=None, record=None):
        self.findings.append(finding(layer, 'error', msg, dataset, record, field, action))

    def warn(self, layer, msg, dataset=None, field=None, action=None, record=None):
        self.findings.append(finding(layer, 'warning', msg, dataset, record, field, action))


def _same(ctx, values, what, dataset, field):
    vals = [v for v in values if v is not None]
    if not vals:
        return None
    if max(vals) - min(vals) > 1e-9 * max(1, abs(max(vals))):
        ctx.err('L6', f'{what} differ between units ({min(vals)} … {max(vals)}); the T1 engine models identical units',
                dataset, field, 'Use identical units, or request engine support for unequal units')
    return vals[0]


def resolve_slots(ctx):
    """asset_id → slot short code (e.g. TRB001) from asset types and role tables; L5/L6 findings for violations."""
    assets = ctx.rows('00_common/assets.csv')
    by_id = {a['asset_id']: a for a in assets if a.get('asset_id')}
    slot = {}
    typ = lambda t: sorted(a['asset_id'] for a in assets if a.get('asset_type') == t)
    lim = TOPOLOGY_LIMITS

    def count_check(name, items, dataset):
        L = lim[name]
        if not L['min'] <= len(items) <= L['max']:
            want = L['min'] if L['min'] == L['max'] else f"{L['min']}–{L['max']}"
            ctx.err('L6', f'{len(items)} {name.replace("_", " ")} found; supported topology T1 needs {want}', dataset,
                    action='Adjust the design or request an engine extension; unsupported topologies are rejected, not adapted')

    # reservoirs
    roles = {r['asset_id']: r.get('reservoir_role') for r in ctx.rows('01_watershed/reservoirs.csv')}
    for role, code in (('upper', 'RES001'), ('lower', 'RES002')):
        ids = [k for k, v in roles.items() if v == role]
        if len(ids) != 1:
            ctx.err('L6', f'Exactly one {role} reservoir is supported ({len(ids)} found)', '01_watershed/reservoirs.csv', 'reservoir_role')
        elif ids[0] in by_id:
            slot[ids[0]] = code
    # catchments: aggregate = a catchment with catchment children (or a single catchment)
    cats = typ('catchment')
    params = sorted(r['catchment_id'] for r in ctx.rows('01_watershed/catchment_parameters.csv') if r.get('catchment_id'))
    aggregates = [c for c in cats if c not in params]
    for i, c in enumerate(aggregates[:1]):
        slot[c] = 'CAT001'
    for i, c in enumerate(params):
        slot.setdefault(c, f'SCT{i + 1:03}')
    turbines = sorted(r['asset_id'] for r in ctx.rows('02_generation/turbines.csv') if r.get('asset_id'))
    count_check('turbines', turbines, '02_generation/turbines.csv')
    for i, t in enumerate(turbines):
        slot[t] = f'TRB{i + 1:03}'
    gens = typ('generator')
    for i, g in enumerate(gens):
        slot[g] = f'GEN{i + 1:03}'
    blocks = sorted(r['solar_block_id'] for r in ctx.rows('02_generation/solar_modules.csv') if r.get('solar_block_id'))
    count_check('solar_blocks', blocks, '02_generation/solar_modules.csv')
    for i, b in enumerate(blocks):
        slot[b] = f'FPV{i + 1:03}'
    trs = ctx.rows('03_electrical/transformers.csv')
    main = sorted(t['asset_id'] for t in trs if t.get('transformer_role') == 'main')
    dist = sorted(t['asset_id'] for t in trs if t.get('transformer_role') == 'distribution')
    count_check('main_transformers', main, '03_electrical/transformers.csv')
    count_check('distribution_transformers', dist, '03_electrical/transformers.csv')
    for i, t in enumerate(main + dist):
        slot[t] = f'TRF{i + 1:03}'
    gc = ctx.doc('03_electrical/grid_connection.json') or {}
    if gc.get('asset_id'):
        slot[gc['asset_id']] = 'GRD001'
    rp = ctx.doc('04_water_distribution/return_pumping.json') or {}
    pumps = ctx.rows('04_water_distribution/pumps.csv')
    ret = sorted(p['asset_id'] for p in pumps if p.get('pump_category') == 'return')
    count_check('return_pumps', ret, '04_water_distribution/pumps.csv')
    if rp.get('pump_ids') and sorted(rp['pump_ids']) != ret:
        ctx.err('L5', 'return_pumping.json pump_ids do not match the return pumps in pumps.csv', '04_water_distribution/return_pumping.json', 'pump_ids')
    for i, p in enumerate(ret):
        slot[p] = f'PMP{i + 1:03}'
    for i, p in enumerate(sorted(p['asset_id'] for p in pumps if p.get('pump_category') != 'return')):
        slot[p] = f'WPM{i + 1:03}'
    if rp.get('pipeline_id'):
        slot[rp['pipeline_id']] = 'RPL001'
    plant_code = {'municipal_water': 'WTP001', 'industrial_water': 'ITP001', 'municipal_wastewater': 'STP001', 'industrial_wastewater': 'ETP001'}
    plants = ctx.rows('04_water_distribution/treatment_plants.csv')
    for role, code in plant_code.items():
        ids = [p['asset_id'] for p in plants if p.get('plant_role') == role]
        if len(ids) != 1:
            ctx.err('L6', f'Exactly one {role.replace("_", " ")} treatment plant is supported ({len(ids)} found)', '04_water_distribution/treatment_plants.csv', 'plant_role')
        else:
            slot[ids[0]] = code
    zones = ctx.rows('04_water_distribution/demand_zones.csv')
    for cat, code, name in (('municipal', 'MZN', 'municipal_zones'), ('industrial', 'IND', 'industrial_zones'), ('agricultural', 'AZN', 'agricultural_zones')):
        ids = sorted(z['asset_id'] for z in zones if z.get('demand_category') == cat)
        count_check(name, ids, '04_water_distribution/demand_zones.csv')
        for i, z in enumerate(ids):
            slot[z] = f'{code}{i + 1:03}'
    tanks = ctx.rows('04_water_distribution/service_tanks.csv')
    mt = sorted((t for t in tanks if t.get('service') == 'municipal'), key=lambda t: slot.get(t.get('zone_id'), 'ZZZ'))
    it = [t for t in tanks if t.get('service') == 'industrial']
    if len(mt) not in (0, 4) or len(it) > 1:
        ctx.err('L6', 'Service tanks: T1 supports one tank per municipal zone (4) and one industrial tank', '04_water_distribution/service_tanks.csv')
    for i, t in enumerate(mt):
        slot[t['asset_id']] = f'SRV{i + 1:03}'
    for t in it:
        slot[t['asset_id']] = 'SRV005'
    buses = {b['asset_id']: b.get('bus_role') for b in ctx.rows('03_electrical/buses.csv')}
    # remaining assets by type
    prefix = {'dam': 'DAM', 'spillway': 'SPW', 'intake': 'INT', 'outlet': 'OUT', 'hydropower_plant': 'HPS', 'penstock': 'PST',
              'solar_plant': 'SPP', 'inverter': 'INV', 'substation': 'SUB', 'bus': 'BUS', 'transmission_line': 'LIN',
              'feeder': 'FDR', 'switchgear': 'SWG', 'electrical_load': 'LOD', 'pump_station': 'RPS', 'pipeline': 'PPL',
              'water_node': 'WND', 'catchment': 'SCX', 'reservoir': 'RSX', 'turbine': 'TRX', 'solar_block': 'FPX',
              'transformer': 'TRX', 'grid_connection': 'GRX', 'pump': 'PMX', 'treatment_plant': 'TPX', 'service_tank': 'SRX',
              'demand_zone': 'DZX', 'generator': 'GEX'}
    # pooling/regional buses keep HG-001 numbering when present
    order = {'pooling': 0, 'regional': 1}
    bus_assets = sorted(typ('bus'), key=lambda b: (order.get(buses.get(b), 2), b))
    for i, b in enumerate(bus_assets):
        slot[b] = f'BUS{i + 1:03}'
    used = {}
    for a in sorted(assets, key=lambda a: (a.get('asset_type') or '', a['asset_id'] or '')):
        if not a.get('asset_id') or a['asset_id'] in slot:
            continue
        t = a.get('asset_type')
        if t == 'monitoring_station':
            continue
        p = prefix.get(t, 'AST')
        used[p] = used.get(p, 0) + 1
        slot[a['asset_id']] = f'{p}{used[p]:03}'
        if p.endswith('X'):
            ctx.warn('L5', f'{t} {a["asset_id"]} is not referenced by its role table and is display-only', '00_common/assets.csv', 'asset_type')
    # monitoring stations: numbered per phase
    st = sorted(a['asset_id'] for a in assets if a.get('asset_type') == 'monitoring_station')
    for i, s in enumerate(st):
        slot[s] = f'MST{i + 1:03}'
    missing = [k for k in slot if k not in by_id and k not in buses]
    for m in missing[:10]:
        ctx.err('L5', f'{m} is referenced by a role table but missing from assets.csv', '00_common/assets.csv', 'asset_id',
                f'Add {m} to assets.csv')
    return slot


def _fit_curve(points):
    """S = k (h - b)^2  ⇔  sqrt(S) = a h + c with a = sqrt(k), b = -c/a. Returns (b, k, max relative error)."""
    pts = sorted((p['elevation_m'], p['storage_m3']) for p in points if p.get('elevation_m') is not None and p.get('storage_m3') is not None)
    if len(pts) < 3:
        return None
    h = np.array([p[0] for p in pts]); s = np.array([p[1] for p in pts])
    if np.any(np.diff(h) <= 0) or np.any(np.diff(s) < 0):
        return 'non_monotonic'
    a, c = np.polyfit(h, np.sqrt(s), 1)
    if a <= 0:
        return 'non_monotonic'
    b, k = -c / a, a * a
    model = k * np.clip(h - b, 0, None) ** 2
    rel = float(np.max(np.abs(model - s)[s > 0] / s[s > 0])) if np.any(s > 0) else 0.0
    return float(b), float(k), rel


def compile_kit(datasets, project_code, approvals, version_label='v1'):
    """datasets: {path: {'records'|'document'|'meta'}}; approvals: {parameter: value} (approved assumptions only).

    → {'bundle', 'findings', 'required_assumptions', 'slots', 'summary', 'ready'}
    """
    ctx = Ctx(datasets)
    hg = hg001_bundle()
    man = ctx.doc('manifest.json') or {}
    for path, spec in BY_PATH.items():
        if spec['requirement'] == 'R' and path not in datasets and path != 'README.md':
            ctx.err('L2', f'Required dataset {path} is missing', path, action='Upload it (download the template from the Data Workspace)')
    slots = resolve_slots(ctx)
    S = lambda aid: slots.get(aid)
    code = lambda aid, phase: f'HG001-P{phase}-{slots[aid]}' if aid in slots else None
    _fk_checks(ctx)

    # ---------------- case.json ----------------
    case = {'schema_version': '1.0.0', 'dataset_version': f'{project_code}-config-{version_label}', 'case_id': project_code,
            'provenance': 'synthetic_assumed', 'seed': None, 'description': man.get('project_name') or project_code,
            'step_seconds': 3600, 'gravity_m_s2': 9.81, 'water_density_kg_m3': 1000}
    sim = ctx.doc('08_simulation/simulation_config.json') or {}
    ini = ctx.doc('08_simulation/initial_conditions.json') or {}
    case['seed'] = sim.get('seed')
    res = {r.get('reservoir_role'): r for r in ctx.rows('01_watershed/reservoirs.csv')}
    curves = ctx.rows('01_watershed/reservoir_curves.csv')
    for role in ('upper', 'lower'):
        r = res.get(role) or {}
        fit = _fit_curve([c for c in curves if c.get('reservoir_id') == r.get('asset_id')]) if r else None
        if fit == 'non_monotonic':
            ctx.err('L5', f'{role} reservoir curve is not strictly increasing in elevation and storage', '01_watershed/reservoir_curves.csv')
            fit = None
        elif fit is None and r:
            ctx.err('L5', f'{role} reservoir curve needs at least 3 points', '01_watershed/reservoir_curves.csv')
        elif fit and fit[2] > 0.05:
            ctx.warn('L5', f'{role} reservoir curve deviates up to {fit[2]:.1%} from the engine\'s parabolic stage-storage model', '01_watershed/reservoir_curves.csv',
                     action='Check the curve; the engine uses the fitted relation S = k(h − h0)²')
        rr = {'bottom_elevation_m': fit[0] if fit else None, 'volume_coefficient_m': fit[1] if fit else None,
              'min_storage_m3': r.get('min_storage_m3'), 'initial_storage_m3': ini.get(f'{role}_storage_m3'),
              'full_storage_m3': r.get('capacity_m3'), 'normal_min_m3': r.get('normal_min_storage_m3'),
              'normal_max_m3': r.get('normal_max_storage_m3'), 'pumping_cutoff_m3': r.get('pumping_cutoff_storage_m3'),
              'flood_elevation_m': r.get('flood_elevation_m'), 'crest_elevation_m': r.get('crest_elevation_m')}
        order = [rr['min_storage_m3'], rr['normal_min_m3'], rr['initial_storage_m3'], rr['normal_max_m3'], rr['pumping_cutoff_m3'], rr['full_storage_m3']]
        if None not in order and order != sorted(order):
            ctx.err('L5', f'{role} reservoir: need min ≤ normal min ≤ initial ≤ normal max ≤ pumping cutoff ≤ capacity', '01_watershed/reservoirs.csv',
                    action='Correct the storage limits or initial_conditions.json')
        case[role] = rr
    turb = ctx.rows('02_generation/turbines.csv')
    pen = (ctx.rows('02_generation/penstocks.csv') or [{}])[0]
    case['hydro'] = {'unit_count': len(turb) or None,
                     'rated_power_w_per_unit': _same(ctx, [t.get('rated_power_w') for t in turb], 'Turbine ratings', '02_generation/turbines.csv', 'rated_power_w'),
                     'min_flow_m3_s_per_unit': _same(ctx, [t.get('min_flow_m3_s') for t in turb], 'Minimum flows', '02_generation/turbines.csv', 'min_flow_m3_s'),
                     'max_flow_m3_s_per_unit': _same(ctx, [t.get('max_flow_m3_s') for t in turb], 'Maximum flows', '02_generation/turbines.csv', 'max_flow_m3_s'),
                     'turbine_efficiency': _same(ctx, [t.get('efficiency_fraction') for t in turb], 'Turbine efficiencies', '02_generation/turbines.csv', 'efficiency_fraction'),
                     'generator_efficiency': _same(ctx, [t.get('generator_efficiency_fraction') for t in turb], 'Generator efficiencies', '02_generation/turbines.csv', 'generator_efficiency_fraction'),
                     'nominal_net_head_m': _same(ctx, [t.get('rated_head_m') for t in turb], 'Rated heads', '02_generation/turbines.csv', 'rated_head_m'),
                     'loss_reference_m': pen.get('head_loss_m_at_reference'), 'loss_reference_flow_m3_s': pen.get('reference_flow_m3_s'),
                     'min_operating_head_m': _same(ctx, [t.get('min_head_m') for t in turb], 'Minimum heads', '02_generation/turbines.csv', 'min_head_m'),
                     'max_operating_head_m': _same(ctx, [t.get('max_head_m') for t in turb], 'Maximum heads', '02_generation/turbines.csv', 'max_head_m')}
    h = case['hydro']
    if None not in (h['min_flow_m3_s_per_unit'], h['max_flow_m3_s_per_unit']) and h['min_flow_m3_s_per_unit'] > h['max_flow_m3_s_per_unit']:
        ctx.err('L5', 'Turbine minimum flow exceeds maximum flow', '02_generation/turbines.csv', 'min_flow_m3_s')
    if None not in (h['rated_power_w_per_unit'], h['max_flow_m3_s_per_unit'], h['nominal_net_head_m'], h['turbine_efficiency'], h['generator_efficiency']):
        p_max = 1000 * 9.81 * h['max_flow_m3_s_per_unit'] * h['nominal_net_head_m'] * h['turbine_efficiency'] * h['generator_efficiency']
        if h['rated_power_w_per_unit'] > p_max * 1.05:
            ctx.err('L5', f'Turbine rating {h["rated_power_w_per_unit"] / 1e6:.2f} MW exceeds ρgQH·η = {p_max / 1e6:.2f} MW at rated head and maximum flow',
                    '02_generation/turbines.csv', 'rated_power_w', 'Physically infeasible: lower the rating or check head/flow/efficiency')
    mods = ctx.rows('02_generation/solar_modules.csv')
    inv = ctx.rows('02_generation/inverters.csv')
    blocks_geo = (ctx.doc('02_generation/solar_blocks.geojson') or {}).get('features', [])
    case['solar'] = {'dc_capacity_w': sum((m.get('module_count') or 0) * (m.get('module_rated_power_w') or 0) for m in mods) or None,
                     'ac_capacity_w': sum(i.get('ac_rating_w') or 0 for i in inv) or None, 'block_count': len(mods) or None,
                     'module_count': sum(m.get('module_count') or 0 for m in mods) or None,
                     'module_power_w': _same(ctx, [m.get('module_rated_power_w') for m in mods], 'Module ratings', '02_generation/solar_modules.csv', 'module_rated_power_w'),
                     'inverter_efficiency': _same(ctx, [i.get('efficiency_fraction') for i in inv], 'Inverter efficiencies', '02_generation/inverters.csv', 'efficiency_fraction'),
                     'temperature_coefficient_per_c': _same(ctx, [m.get('temperature_coefficient_per_c') for m in mods], 'Temperature coefficients', '02_generation/solar_modules.csv', 'temperature_coefficient_per_c'),
                     'tilt_deg': _same(ctx, [m.get('tilt_deg') for m in mods], 'Tilts', '02_generation/solar_modules.csv', 'tilt_deg'),
                     'azimuth_deg': _same(ctx, [m.get('azimuth_deg') for m in mods], 'Azimuths', '02_generation/solar_modules.csv', 'azimuth_deg'),
                     'planning_area_m2': None, 'covered_evaporation_reduction_fraction': None, 'annual_screening_wh': None}
    if blocks_geo and len(blocks_geo) != len(mods):
        ctx.warn('L4', f'{len(blocks_geo)} solar block polygons for {len(mods)} configured blocks', '02_generation/solar_blocks.geojson')
    if case['solar']['ac_capacity_w'] and case['solar']['dc_capacity_w'] and case['solar']['ac_capacity_w'] > case['solar']['dc_capacity_w']:
        ctx.warn('L5', 'Inverter AC capacity exceeds DC capacity', '02_generation/inverters.csv', 'ac_rating_w')
    pumps = [p for p in ctx.rows('04_water_distribution/pumps.csv') if p.get('pump_category') == 'return']
    rp = ctx.doc('04_water_distribution/return_pumping.json') or {}
    case['pump'] = {'unit_count': len(pumps) or None,
                    'rated_power_w_per_unit': _same(ctx, [p.get('rated_power_w') for p in pumps], 'Return pump ratings', '04_water_distribution/pumps.csv', 'rated_power_w'),
                    'max_flow_m3_s_per_unit': _same(ctx, [p.get('max_flow_m3_s') for p in pumps], 'Return pump flows', '04_water_distribution/pumps.csv', 'max_flow_m3_s'),
                    'pump_efficiency': _same(ctx, [p.get('efficiency_fraction') for p in pumps], 'Pump efficiencies', '04_water_distribution/pumps.csv', 'efficiency_fraction'),
                    'motor_efficiency': _same(ctx, [p.get('motor_efficiency_fraction') for p in pumps], 'Motor efficiencies', '04_water_distribution/pumps.csv', 'motor_efficiency_fraction'),
                    'drive_efficiency': _same(ctx, [p.get('drive_efficiency_fraction') for p in pumps], 'Drive efficiencies', '04_water_distribution/pumps.csv', 'drive_efficiency_fraction'),
                    'nominal_head_m': rp.get('nominal_head_m'), 'loss_reference_m': rp.get('head_loss_m_at_reference'),
                    'loss_reference_flow_m3_s': rp.get('reference_flow_m3_s'), 'min_operating_head_m': rp.get('min_head_m'),
                    'max_operating_head_m': rp.get('max_head_m'), 'return_delay_steps': rp.get('delay_steps')}
    pm = case['pump']
    if None not in (pm['rated_power_w_per_unit'], pm['max_flow_m3_s_per_unit'], pm['nominal_head_m'], pm['pump_efficiency'], pm['motor_efficiency'], pm['drive_efficiency']):
        need = 1000 * 9.81 * pm['max_flow_m3_s_per_unit'] * pm['nominal_head_m'] / (pm['pump_efficiency'] * pm['motor_efficiency'] * pm['drive_efficiency'])
        if need > pm['rated_power_w_per_unit'] * 1.25:
            ctx.warn('L5', f'Return pump at maximum flow and nominal head needs {need / 1e6:.2f} MW, above its {pm["rated_power_w_per_unit"] / 1e6:.2f} MW rating; '
                     'the engine limits flow by power', '04_water_distribution/pumps.csv', 'rated_power_w')
    buses = {b['asset_id']: b for b in ctx.rows('03_electrical/buses.csv')}
    trs = ctx.rows('03_electrical/transformers.csv')
    main = [t for t in trs if t.get('transformer_role') == 'main']
    dist = [t for t in trs if t.get('transformer_role') == 'distribution']
    gc = ctx.doc('03_electrical/grid_connection.json') or {}
    pool = [b for b in buses.values() if b.get('bus_role') == 'pooling']
    reg = [b for b in buses.values() if b.get('bus_role') == 'regional']
    if len(pool) != 1 or len(reg) != 1:
        ctx.err('L6', 'T1 needs exactly one pooling bus and one regional bus', '03_electrical/buses.csv', 'bus_role')
    case['grid'] = {'frequency_hz': gc.get('frequency_hz'), 'pooling_voltage_v': pool[0]['nominal_voltage_v'] if pool else None,
                    'regional_voltage_v': reg[0]['nominal_voltage_v'] if reg else None,
                    'main_transformer_va': main[0].get('rated_capacity_va') if main else None,
                    'distribution_transformer_count': len(dist) or None,
                    'distribution_transformer_va': _same(ctx, [t.get('rated_capacity_va') for t in dist], 'Distribution transformer ratings', '03_electrical/transformers.csv', 'rated_capacity_va'),
                    'import_limit_w': gc.get('import_limit_w'), 'export_limit_w': gc.get('export_limit_w'),
                    'power_factor_target': gc.get('power_factor_target'), 'voltage_min_pu': gc.get('voltage_min_pu'),
                    'voltage_max_pu': gc.get('voltage_max_pu'), 'loading_warning_fraction': gc.get('loading_warning_fraction'),
                    'loading_limit_fraction': gc.get('loading_limit_fraction')}
    zones = ctx.rows('04_water_distribution/demand_zones.csv')
    zc = lambda c: [z for z in zones if z.get('demand_category') == c]
    wd = ctx.rows('04_water_distribution/water_demand.csv')

    def mean_flow(cat):
        by_node = {}
        for r in wd:
            if r.get('demand_category') == cat and r.get('demand_m3_s') is not None:
                by_node.setdefault(r['demand_node_id'], []).append(r['demand_m3_s'])
        return sum(sum(v) / len(v) for v in by_node.values()) if by_node else None

    plants = {p.get('plant_role'): p for p in ctx.rows('04_water_distribution/treatment_plants.csv')}
    tanks = ctx.rows('04_water_distribution/service_tanks.csv')
    mtanks = [t for t in tanks if t.get('service') == 'municipal']
    itanks = [t for t in tanks if t.get('service') == 'industrial']
    mun, ind, agr = mean_flow('municipal'), mean_flow('industrial'), mean_flow('agricultural')
    case['water'] = {
        'population': sum(z.get('population') or 0 for z in zc('municipal')) or None,
        'households': sum(z.get('households') or 0 for z in zc('municipal')) or None,
        'municipal_zone_count': len(zc('municipal')) or None, 'industry_count': sum(z.get('facility_count') or 0 for z in zc('industrial')) or None,
        'agricultural_zone_count': len(zc('agricultural')) or None, 'agricultural_area_m2': sum(z.get('area_m2') or 0 for z in zc('agricultural')) or None,
        'municipal_delivered_m3_day': mun * 86400 if mun is not None else None,
        'industrial_delivered_m3_day': ind * 86400 if ind is not None else None,
        'agricultural_delivered_m3_year': agr * 365 * 86400 if agr is not None else None,
        'environmental_flow_m3_s': (res.get('lower') or {}).get('environmental_release_m3_s'),
        'treatment_recovery_fraction': (plants.get('municipal_water') or {}).get('recovery_fraction'),
        'municipal_distribution_efficiency': _same(ctx, [z.get('distribution_efficiency_fraction') for z in zc('municipal')], 'Municipal efficiencies', '04_water_distribution/demand_zones.csv', 'distribution_efficiency_fraction'),
        'industrial_distribution_efficiency': _same(ctx, [z.get('distribution_efficiency_fraction') for z in zc('industrial')], 'Industrial efficiencies', '04_water_distribution/demand_zones.csv', 'distribution_efficiency_fraction'),
        'irrigation_efficiency': _same(ctx, [z.get('distribution_efficiency_fraction') for z in zc('agricultural')], 'Irrigation efficiencies', '04_water_distribution/demand_zones.csv', 'distribution_efficiency_fraction'),
        'municipal_treatment_output_m3_day': (plants.get('municipal_water') or {}).get('design_output_m3_day'),
        'industrial_treatment_output_m3_day': (plants.get('industrial_water') or {}).get('design_output_m3_day'),
        'stp_input_capacity_m3_day': (plants.get('municipal_wastewater') or {}).get('capacity_m3_day'),
        'etp_input_capacity_m3_day': (plants.get('industrial_wastewater') or {}).get('capacity_m3_day'),
        'municipal_tank_count': len(mtanks) or None,
        'municipal_tank_capacity_m3': _same(ctx, [t.get('capacity_m3') for t in mtanks], 'Municipal tank capacities', '04_water_distribution/service_tanks.csv', 'capacity_m3'),
        'industrial_tank_capacity_m3': itanks[0].get('capacity_m3') if itanks else None,
        'wastewater_generation_fraction': None, 'wastewater_recovery_fraction': None, 'reuse_target_fraction': None,
        'pressure_min_m': None, 'pressure_max_m': None}
    w = case['water']
    for role, cap_key, out_key in (('municipal_water', None, 'municipal_treatment_output_m3_day'), ('industrial_water', None, 'industrial_treatment_output_m3_day')):
        p = plants.get(role) or {}
        if p.get('capacity_m3_day') and w[out_key] and w[out_key] > p['capacity_m3_day']:
            ctx.err('L5', f'{role.replace("_", " ")} design output exceeds plant capacity', '04_water_distribution/treatment_plants.csv', 'design_output_m3_day')
    if w['municipal_delivered_m3_day'] and w['municipal_treatment_output_m3_day'] and w['municipal_distribution_efficiency']:
        if w['municipal_delivered_m3_day'] / w['municipal_distribution_efficiency'] > w['municipal_treatment_output_m3_day'] * 1.001:
            ctx.err('L5', 'Municipal demand divided by distribution efficiency exceeds the treatment design output', '04_water_distribution/water_demand.csv',
                    action='Increase treatment output or reduce the design demand')
    case['provisional'] = {k: None for k in ('turbine_delay_steps', 'upper_seepage_fraction_per_day', 'lower_seepage_fraction_per_day',
                                             'lower_local_land_catchment_m2', 'exposed_basin_runoff_fraction', 'distribution_head_m',
                                             'distribution_efficiency', 'electrical_loss_fraction', 'solar_nonthermal_loss_fraction',
                                             'reuse_enabled', 'water_residual_absolute_m3', 'water_residual_relative', 'electricity_residual_w')}
    for k in ('hydraulic_loss_model', 'hydro_min_flow', 'head_map', 'lower_spill_policy', 'upper_spill_policy'):
        case['provisional'][k] = 'project assumption (see assumptions register)'
    disp_cfg = ctx.doc('08_simulation/dispatch_config.json') or {}
    case['seasonal_upper_target_m3'] = disp_cfg.get('seasonal_upper_target_m3') or [None] * 12

    # ---------------- other engine files ----------------
    hydrology = _hydrology(ctx)
    weather = _weather(ctx, hg['config/weather.json'], sim)
    loads = ctx.rows('03_electrical/electrical_loads.csv')
    demand, peak_hours = _demand(ctx, loads, man.get('timezone') or 'UTC')
    series = _forcing_series(ctx)
    dispatch = deepcopy(hg['config/dispatch.json'])
    dispatch['hybrid'] = {'storage_band_m3': disp_cfg.get('hybrid_storage_band_m3'), 'pump_fraction_at_target': disp_cfg.get('hybrid_pump_fraction_at_target')}
    dispatch['demand_peak_hour_ist'] = peak_hours
    dispatch['load_shed_order'] = disp_cfg.get('load_shed_order') or [None]
    if disp_cfg.get('load_shed_order') and sorted(disp_cfg['load_shed_order']) != sorted(hg['config/dispatch.json']['load_shed_order']):
        ctx.err('L2', 'load_shed_order must list each load category exactly once', '08_simulation/dispatch_config.json', 'load_shed_order')
    geography = _geography(ctx, man, project_code, sim, hg['geography.json'], version_label)
    water_network = _water_network(ctx, slots, hg['config/water_network.json'])
    electrical = _electrical(ctx, slots, hg['config/electrical_network.json'], loads)
    scenarios = _scenarios(ctx, slots, hg['config/scenarios.json'])
    bundle = {'case.json': case, 'geography.json': geography, 'config/demand.json': demand, 'config/dispatch.json': dispatch,
              'config/electrical_network.json': electrical, 'config/hydrology.json': hydrology, 'config/scenarios.json': scenarios,
              'config/telemetry.json': deepcopy(hg['config/telemetry.json']), 'config/water_network.json': water_network,
              'config/weather.json': weather}
    if series:
        bundle['config/forcing_series.json'] = series
    grid = ((ctx.d.get('01_watershed/dem.tif') or {}).get('meta') or {}).get('display_grid')
    if grid:
        # Display-only terrain for this version's GIS views (never read by the engine); hashed with the bundle.
        bundle['display/terrain.json'] = {**grid, 'provenance': 'project_upload', 'vertical_datum_id': man.get('vertical_datum'),
                                          'note': f'{project_code} uploaded DEM resampled for display; heights as uploaded.'}

    # ---------------- assumptions ----------------
    proposed = {a['parameter']: a for a in (ctx.doc('00_common/assumptions.json') or []) if isinstance(a, dict) and a.get('parameter')}
    required = []
    for name in ENGINE_FILES:
        for p in nulls(bundle[name]):
            if p in OPTIONAL_NULLS.get(name, set()) or p.endswith('.asset_code'):
                continue
            key = f'{name}:{p}'
            if key in approvals:
                set_path(bundle[name], p, approvals[key])
                continue
            ref = get_path(hg[name], p)
            prop = proposed.get(key)
            required.append({'parameter': key, 'file': name, 'path': p, 'suggested_value': prop['value'] if prop else ref,
                             'suggestion_source': 'kit assumptions.json' if prop else 'HG-001 reference value (not applied unless approved)',
                             'unit': (prop or {}).get('unit') or _unit_hint(p), 'justification': (prop or {}).get('justification')})
    for key in approvals:
        f, _, p = key.partition(':')
        if f in bundle and get_path(bundle[f], p) is None and p not in OPTIONAL_NULLS.get(f, set()):
            pass
    if required:
        ctx.findings.append(finding('L6', 'error', f'{len(required)} engine parameters need an explicitly approved assumption', '00_common/assumptions.json',
                                    action='Review and approve each assumption in Data Validation'))
    # ---------------- registry ----------------
    registry = _registry(ctx, slots, geography, project_code) if not any(f['severity'] == 'error' and f['layer'] in ('L2',) and f['dataset'] == '00_common/assets.csv' for f in ctx.findings) else None
    if registry:
        bundle['registry.json'] = registry
    # ---------------- readiness / preflight ----------------
    blocking = [f for f in ctx.findings if f['severity'] == 'error']
    if not blocking and not required:
        try:
            from ..config_contract import CaseConfig
            CaseConfig.model_validate(case)
        except Exception as e:  # noqa: BLE001 — surfaced as a readiness finding
            ctx.err('L6', f'Engine configuration rejected: {str(e)[:300]}', 'case.json')
    manifest = {'schema_version': '1.0.0', 'dataset_version': case['dataset_version'], 'stage': 'project', 'seed': case['seed'],
                'provenance': 'project_upload', 'files': {n: canonical_sha256(bundle[n]) for n in sorted(bundle)},
                'validation': {}, 'hash_encoding': 'sha256 of canonical JSON'}
    bundle['manifest.json'] = manifest
    bundle['__bundle_sha256__'] = canonical_sha256(manifest['files'])
    ready = not any(f['severity'] == 'error' for f in ctx.findings) and not required
    return {'bundle': bundle, 'findings': ctx.findings, 'required_assumptions': required, 'slots': slots, 'ready': ready,
            'summary': {'assets': len(ctx.rows('00_common/assets.csv')), 'slots': len(slots), 'turbines': case['hydro']['unit_count'],
                        'solar_blocks': case['solar']['block_count'], 'return_pumps': case['pump']['unit_count'],
                        'upper_capacity_m3': case['upper']['full_storage_m3'], 'lower_capacity_m3': case['lower']['full_storage_m3'],
                        'hydro_capacity_w': (case['hydro']['unit_count'] or 0) * (case['hydro']['rated_power_w_per_unit'] or 0),
                        'solar_dc_w': case['solar']['dc_capacity_w'], 'population': case['water']['population']}}


def _unit_hint(path):
    for suffix, unit in (('_m3_s', 'm3/s'), ('_m3_day', 'm3/d'), ('_m3_year', 'm3/yr'), ('_m3', 'm3'), ('_m2', 'm2'), ('_w', 'W'), ('_wh', 'Wh'),
                         ('_va', 'VA'), ('_m', 'm'), ('_fraction', 'fraction'), ('_per_day', '1/d'), ('_mm', 'mm'), ('_hours', 'h'),
                         ('_days', 'd'), ('_steps', 'steps'), ('_kv', 'kV')):
        if path.endswith(suffix):
            return unit
    return None


def _fk_checks(ctx):
    """L5 referential integrity for every column with a `references` declaration."""
    ids = {}
    for path, spec in BY_PATH.items():
        if spec['format'] != 'table':
            continue
        for c in spec['columns']:
            ref = c.get('references')
            if not ref:
                continue
            if ref == 'assets.asset_id':
                ref = '00_common/assets.asset_id'
            ref_path, ref_col = ref.rsplit('.', 1)
            ref_path += '.csv'
            if ref_path not in ids:
                ids[ref_path] = {r.get(ref_col) for r in ctx.rows(ref_path)}
            if ref_path not in ctx.d:
                continue
            bad = [(n, r[c['name']]) for n, r in enumerate(ctx.rows(path), start=2) if r.get(c['name']) is not None and r[c['name']] not in ids[ref_path]]
            for n, v in bad[:5]:
                ctx.err('L5', f'{c["name"]} {v!r} does not exist in {ref_path}', path, c['name'], f'Add {v} to {ref_path} or correct the reference', n)
            if len(bad) > 5:
                ctx.err('L5', f'{len(bad) - 5} more unknown references in {c["name"]}', path, c['name'])
    conns = ctx.rows('00_common/connections.csv')
    assets = {a.get('asset_id') for a in ctx.rows('00_common/assets.csv')}
    linked = {c.get('from_asset_id') for c in conns} | {c.get('to_asset_id') for c in conns}
    orphan = sorted(a for a in assets - linked if a)
    if orphan:
        ctx.warn('L5', f'{len(orphan)} assets have no connections: {", ".join(orphan[:8])}', '00_common/connections.csv',
                 action='Connect them or confirm they are descriptive only')
    for a in ctx.rows('00_common/assets.csv'):
        if a.get('asset_type') in ('reservoir', 'pump', 'turbine', 'service_tank', 'treatment_plant', 'water_node') and a.get('elevation_m') is None:
            ctx.err('L3', f'{a["asset_id"]}: elevation_m is required for {a["asset_type"]}', '00_common/assets.csv', 'elevation_m')
    # L4: assets inside the study area
    sa = (ctx.doc('00_common/study_area.geojson') or {}).get('features') or []
    if sa:
        from shapely.geometry import Point, shape
        from shapely.ops import unary_union
        area = unary_union([shape(f['geometry']) for f in sa if f.get('geometry')]).buffer(0.01)
        out = [a['asset_id'] for a in ctx.rows('00_common/assets.csv')
               if a.get('longitude_deg') is not None and a.get('latitude_deg') is not None and not area.contains(Point(a['longitude_deg'], a['latitude_deg']))]
        if out:
            ctx.err('L4', f'{len(out)} assets lie outside the study area: {", ".join(out[:6])}', '00_common/assets.csv', 'longitude_deg',
                    'Check coordinate order (longitude, latitude) and the study area polygon')
    # L3: time series coverage
    for path in ('01_watershed/weather.csv', '02_generation/solar_weather.csv'):
        rows = ctx.rows(path)
        if rows:
            ts = sorted({r['timestamp_utc'] for r in rows if r.get('timestamp_utc')})
            if ts and (not ts[0].startswith('2025-01-01') or not ts[-1].startswith('2025-12-31')):
                ctx.warn('L3', f'{path} covers {ts[0][:10]} … {ts[-1][:10]}; the T1 engine summarises a full 2025 year', path, 'timestamp_utc')
            hours = {t[:13] for t in ts}
            if len(hours) != len(ts):
                ctx.err('L3', 'Timestamps are not aligned to whole hours', path, 'timestamp_utc')


def _hydrology(ctx):
    p = ctx.rows('01_watershed/catchment_parameters.csv')
    area = sum(r.get('area_m2') or 0 for r in p)

    def wmean(k):
        vals = [(r.get(k), r.get('area_m2') or 0) for r in p if r.get(k) is not None]
        if not vals or not area:
            return None
        if len({v for v, _ in vals}) > 1:
            ctx.warn('L5', f'{k} differs between catchments; the lumped T1 hydrology uses the area-weighted mean',
                     '01_watershed/catchment_parameters.csv', k)
        return sum(v * a for v, a in vals) / sum(a for _, a in vals)
    return {'schema_version': '1.0.0', 'provenance': 'project_upload', 'soil_capacity_mm': wmean('soil_capacity_mm'),
            'infiltration_rate_mm_h': wmean('infiltration_rate_mm_h'), 'groundwater_recession_days': wmean('groundwater_recession_days'),
            'surface_response_hours': wmean('surface_response_hours'),
            'groundwater_percolation_fraction_per_day': wmean('groundwater_percolation_fraction_per_day'),
            'deep_loss_fraction_per_day': wmean('deep_loss_fraction_per_day'), 'deep_loss_note': 'From catchment_parameters.csv or an approved assumption',
            'warmup_min_days': 365}


def _weather(ctx, hg_weather, sim):
    """Monthly rainfall climatology, sub-catchment factors and annual ET from weather.csv (area-weighted)."""
    rows = ctx.rows('01_watershed/weather.csv')
    params = sorted(ctx.rows('01_watershed/catchment_parameters.csv'), key=lambda r: r.get('catchment_id') or '')
    out = {'schema_version': '1.0.0', 'year': 2025, 'seed': sim.get('seed'), 'provenance': 'project_upload',
           'monthly_rainfall_mm': [None] * 12, 'climate_multipliers': deepcopy(hg_weather['climate_multipliers']),
           'subcatchment_rain_factors': [None] * max(1, len(params)), 'annual_reference_et_mm': None,
           'solar_model': hg_weather['solar_model'], 'warmup_years': hg_weather['warmup_years']}
    if not rows or not params:
        return out
    areas = {r['catchment_id']: r.get('area_m2') or 0 for r in params}
    total = sum(areas.values())
    monthly = {c: [0.0] * 12 for c in areas}
    et = {c: 0.0 for c in areas}
    years = set()
    for r in rows:
        c = r.get('catchment_id')
        if c not in monthly or not r.get('timestamp_utc'):
            continue
        years.add(r['timestamp_utc'][:4])
        monthly[c][int(r['timestamp_utc'][5:7]) - 1] += r.get('rainfall_mm') or 0.0
        et[c] += r.get('evaporation_mm') or 0.0
    ny = max(1, len(years))
    base = [sum(monthly[c][m] * areas[c] for c in areas) / total / ny for m in range(12)]
    out['monthly_rainfall_mm'] = base
    tot = sum(base)
    out['subcatchment_rain_factors'] = [(sum(monthly[c]) / ny) / tot if tot else None for c in sorted(areas)]
    ets = sum(et[c] * areas[c] for c in areas) / total / ny
    out['annual_reference_et_mm'] = ets if ets > 0 else None
    if any(r.get('evaporation_mm') is None for r in rows[:100]):
        out['annual_reference_et_mm'] = None
    return out


HOURS_2025 = 8760


def _hour_index(ts):
    """Hour of year 2025 (0-based) for an ISO UTC timestamp at interval start, or None outside 2025."""
    from datetime import datetime, timezone
    if not ts or not str(ts).startswith('2025-'):
        return None
    t = datetime(int(ts[0:4]), int(ts[5:7]), int(ts[8:10]), int(ts[11:13]), tzinfo=timezone.utc)
    return int((t - datetime(2025, 1, 1, tzinfo=timezone.utc)).total_seconds() // 3600)


def _full(values):
    return values is not None and all(v is not None for v in values)


def _forcing_series(ctx):
    """Full-year 2025 hourly weather and solar resource from the kit, used directly by the engine (A1).

    Used only when every hour of 2025 is present (for every catchment); otherwise the engine generates synthetic
    hourly weather calibrated to the kit's monthly climatology and a finding says so."""
    params = sorted(ctx.rows('01_watershed/catchment_parameters.csv'), key=lambda r: r.get('catchment_id') or '')
    cids = [r.get('catchment_id') for r in params]
    areas = np.array([r.get('area_m2') or 0.0 for r in params], dtype=float)
    out = {'schema_version': '1.0.0', 'year': 2025, 'provenance': 'project_upload', 'interval': 'hourly, UTC interval start',
           'catchment_ids': cids, 'weather': None, 'solar': None}
    cols = ('rainfall_mm', 'air_temperature_c', 'relative_humidity_pct', 'wind_speed_m_s', 'evaporation_mm')
    grid = {c: {k: [None] * HOURS_2025 for k in cols} for c in cids}
    for r in ctx.rows('01_watershed/weather.csv'):
        i, c = _hour_index(r.get('timestamp_utc')), r.get('catchment_id')
        if i is None or c not in grid:
            continue
        for k in cols:
            grid[c][k][i] = r.get(k)
    if cids and areas.sum() > 0 and all(_full(grid[c]['rainfall_mm']) and _full(grid[c]['air_temperature_c']) for c in cids):
        w = areas / areas.sum()
        mean = lambda k: [float(x) for x in np.average(np.array([grid[c][k] for c in cids], dtype=float), axis=0, weights=w)]
        out['weather'] = {'rainfall_mm_by_catchment': [[float(v) for v in grid[c]['rainfall_mm']] for c in cids],
                          'air_temperature_c': mean('air_temperature_c'),
                          'relative_humidity_pct': mean('relative_humidity_pct') if all(_full(grid[c]['relative_humidity_pct']) for c in cids) else None,
                          'wind_speed_m_s': mean('wind_speed_m_s') if all(_full(grid[c]['wind_speed_m_s']) for c in cids) else None,
                          'reference_et_mm': mean('evaporation_mm') if all(_full(grid[c]['evaporation_mm']) for c in cids) else None}
    elif ctx.rows('01_watershed/weather.csv'):
        ctx.warn('L3', 'weather.csv does not cover every hour of 2025 for every catchment; the engine will generate synthetic hourly '
                 'weather calibrated to its monthly climatology', '01_watershed/weather.csv', 'timestamp_utc')
    sol = {k: [None] * HOURS_2025 for k in ('ghi_w_m2', 'air_temperature_c', 'wind_speed_m_s')}
    for r in ctx.rows('02_generation/solar_weather.csv'):
        i = _hour_index(r.get('timestamp_utc'))
        if i is not None:
            for k in sol:
                sol[k][i] = r.get(k)
    if _full(sol['ghi_w_m2']) and _full(sol['air_temperature_c']):
        out['solar'] = {'ghi_w_m2': [float(v) for v in sol['ghi_w_m2']], 'air_temperature_c': [float(v) for v in sol['air_temperature_c']],
                        'wind_speed_m_s': [float(v) for v in sol['wind_speed_m_s']] if _full(sol['wind_speed_m_s']) else None}
    elif ctx.rows('02_generation/solar_weather.csv'):
        ctx.warn('L3', 'solar_weather.csv does not cover every hour of 2025; the engine will use clear-sky irradiance with synthetic cloud',
                 '02_generation/solar_weather.csv', 'timestamp_utc')
    return out if out['weather'] or out['solar'] else None


def _demand_profiles(ctx, loads):
    """Per-category electrical demand from electrical_demand.csv: a full 2025 hourly series, else a mean day by UTC hour."""
    cat_of = {l.get('asset_id'): l.get('category') for l in loads}
    series, days = {}, {}
    for r in ctx.rows('03_electrical/electrical_demand.csv'):
        c, ts, p = cat_of.get(r.get('load_id')), r.get('timestamp_utc'), r.get('active_power_w')
        if c not in PROFILED or not ts or p is None:
            continue
        i = _hour_index(ts)
        if i is not None:
            series.setdefault(c, {}).setdefault(i, 0.0)
            series[c][i] += p
        days.setdefault(c, {}).setdefault((ts[:10], int(ts[11:13])), 0.0)
        days[c][(ts[:10], int(ts[11:13]))] += p
    out = {}
    for c in days:
        if len(series.get(c, {})) == HOURS_2025:
            out[c] = {'series_w': [series[c][i] for i in range(HOURS_2025)]}
            continue
        by_hour = {}
        for (_, h), v in days[c].items():
            by_hour.setdefault(h, []).append(v)
        if len(by_hour) == 24:
            out[c] = {'profile_utc_hour_w': [sum(by_hour[h]) / len(by_hour[h]) for h in range(24)]}
        else:
            ctx.warn('L3', f'{c}: electrical_demand.csv covers {len(by_hour)} of 24 hours; the engine uses a raised-cosine profile', '03_electrical/electrical_demand.csv')
    return out


def _demand(ctx, loads, timezone_name='UTC'):
    cats, peaks = {}, {}
    for l in loads:
        c = l.get('category')
        if c in PUMPING_CATEGORIES or c is None:
            if l.get('average_active_power_w') or l.get('peak_active_power_w'):
                ctx.err('L5', f'{c} power is computed by the engine from flow and lift; leave the power columns empty', '03_electrical/electrical_loads.csv',
                        'average_active_power_w')
            continue
        cats.setdefault(c, {'average_w': 0.0, 'peak_w': 0.0})
        for k, col_ in (('average_w', 'average_active_power_w'), ('peak_w', 'peak_active_power_w')):
            v = l.get(col_)
            cats[c][k] = None if v is None or cats[c][k] is None else cats[c][k] + v
        if l.get('peak_hour_local') is not None:
            peaks[c] = l['peak_hour_local']
    for c in PROFILED:
        cats.setdefault(c, {'average_w': None, 'peak_w': None})
        peaks.setdefault(c, None)
        if cats[c]['average_w'] and cats[c]['peak_w'] and cats[c]['peak_w'] < cats[c]['average_w']:
            ctx.err('L5', f'{c}: peak below average', '03_electrical/electrical_loads.csv', 'peak_active_power_w')
    # Uploaded hourly demand replaces the raised-cosine shape; its mean and peak become the category values.
    profiles = _demand_profiles(ctx, loads)
    for c, prof in profiles.items():
        values = prof.get('series_w') or prof['profile_utc_hour_w']
        mean_w, peak_w = float(np.mean(values)), float(np.max(values))
        if cats[c]['average_w'] and abs(mean_w - cats[c]['average_w']) > 0.1 * cats[c]['average_w']:
            ctx.warn('L5', f'{c}: mean of electrical_demand.csv ({mean_w / 1e6:.2f} MW) differs from electrical_loads average '
                     f'({cats[c]["average_w"] / 1e6:.2f} MW) by more than 10 %; the hourly data are used', '03_electrical/electrical_demand.csv')
        cats[c].update(prof, average_w=mean_w, peak_w=peak_w)
        if peaks[c] is None:  # derived from the data: hour of the profile maximum, on the engine's IST interval-midpoint clock
            day = prof.get('profile_utc_hour_w') or [float(np.mean(values[h::24])) for h in range(24)]
            peaks[c] = float((int(np.argmax(day)) + 6) % 24)
    source = 'uploaded hourly data where supplied, else daily raised cosine normalised to the category average'
    return ({'schema_version': '1.0.0', 'provenance': 'project_upload', 'display_timezone': timezone_name,
             'profiles': source if profiles else 'daily_cosine_normalized_to_category_average', 'categories': cats}, peaks)


def _geography(ctx, man, project_code, sim, hg_geo, version_label='v1'):
    params = sorted(ctx.rows('01_watershed/catchment_parameters.csv'), key=lambda r: r.get('catchment_id') or '')
    anchor = man.get('anchor_lon_lat')
    sa = (ctx.doc('00_common/study_area.geojson') or {}).get('features') or []
    if not anchor and sa:
        from shapely.geometry import shape
        c = shape(sa[0]['geometry']).centroid
        anchor = [round(c.x, 6), round(c.y, 6)]
    dem = (ctx.d.get('01_watershed/dem.tif') or {}).get('meta') or {}
    ns = hg_geo['uuid_namespace'] if project_code == 'HG-001' else str(uuid5(NAMESPACE_URL, f'hydrogrid:project:{project_code}/{version_label}'))
    extent = hg_geo['engineering_extent_m']
    if sa and anchor:
        from shapely.geometry import shape
        from shapely.ops import transform as stransform
        t = _transformer('EPSG:4326', man.get('engineering_crs') or 'EPSG:32643')
        g = stransform(lambda x, y, z=None: t.transform(x, y), shape(sa[0]['geometry']))
        minx, miny, maxx, maxy = g.bounds
        extent = [round(maxx - minx), round(maxy - miny)]
    return {'schema_version': '1.0.0', 'dataset_version': f'{project_code}-geography', 'case_id': project_code, 'provenance': 'project_upload',
            'seed': sim.get('seed'), 'anchor_lon_lat': anchor, 'horizontal_crs': man.get('engineering_crs'), 'exchange_crs': 'EPSG:4326',
            'vertical_datum_id': man.get('vertical_datum'), 'ellipsoid_offset_m': None, 'display_timezone': man.get('timezone'),
            'regional_extent_m': [max(extent) * 1.5] * 2, 'engineering_extent_m': extent,
            'dem_resolution_m': (dem.get('resolution_m') or [None])[0], 'terrain_elevation_range_m': [dem.get('min_m'), dem.get('max_m')],
            'land_catchment_area_m2': sum(r.get('area_m2') or 0 for r in params) or None,
            'subcatchment_area_targets_m2': [r.get('area_m2') for r in params] or [None],
            'uuid_namespace': ns, 'vertical_display_note': 'Project elevations as uploaded; datum ' + str(man.get('vertical_datum'))}


def _water_network(ctx, slots, hg_wn):
    nodes = {n['asset_id']: n for n in ctx.rows('04_water_distribution/water_nodes.csv')}
    pipes = ctx.rows('04_water_distribution/pipes.csv')
    tanks = {t['asset_id']: t for t in ctx.rows('04_water_distribution/service_tanks.csv')}
    zones = {z['asset_id']: z for z in ctx.rows('04_water_distribution/demand_zones.csv')}
    wd = ctx.rows('04_water_distribution/water_demand.csv')
    flow = {}
    for r in wd:
        if r.get('demand_m3_s') is not None:
            flow.setdefault(r['demand_node_id'], []).append(r['demand_m3_s'])
    zflow = {k: sum(v) / len(v) for k, v in flow.items()}

    def share(zone_id, cat):
        tot = sum(v for k, v in zflow.items() if (zones.get(k) or {}).get('demand_category') == cat)
        return zflow.get(zone_id, 0) / tot if tot else None

    def name(node_id):
        n = nodes.get(node_id) or {}
        s = slots.get(n.get('served_asset_id'))
        role = n.get('node_role')
        if not s:
            return None
        return {'reservoir_source': s, 'clearwell': f'{s}_CW', 'treatment_inlet': f'{s}_IN', 'tank_inlet': f'{s}_IN', 'tank': s,
                'demand': s, 'irrigation_offtake': s}.get(role)

    out = {'schema_version': '1.0.0', 'dataset_version': 'project', 'provenance': 'project_upload', 'status': 'project upload',
           'description': 'Compiled from water_nodes.csv, pipes.csv, service_tanks.csv and water_demand.csv',
           'solver': deepcopy(hg_wn['solver']), 'limits': {'velocity_warning_m_s': None},
           'leak': {'discharge_coefficient': None, 'reference_pressure_m': None},
           'transmission': {'note': 'Demand-driven solve from gravity sources (project).', 'sources': {}, 'destinations': {}},
           'distribution': {'note': 'Project distribution network; tank level dynamics not simulated.', 'tanks': {}, 'service_nodes': {}, 'pipes': []}}
    for nid, n in nodes.items():
        nm = name(nid)
        if nm is None:
            if n.get('node_role') != 'junction':
                ctx.err('L5', f'Water node {nid}: served_asset_id must name a reservoir, plant, tank or zone', '04_water_distribution/water_nodes.csv', 'served_asset_id')
            continue
        if n['node_role'] == 'reservoir_source':
            if slots.get(n.get('served_asset_id')) != 'RES002':
                ctx.err('L6', 'T1 supports water abstraction from the lower reservoir only', '04_water_distribution/water_nodes.csv', 'served_asset_id')
            out['transmission']['sources'][nm] = {'head': 'lower_reservoir_stage', 'elevation_m': n.get('elevation_m')}
        elif n['node_role'] == 'clearwell':
            out['transmission']['sources'][nm] = {'head': 'fixed', 'elevation_m': n.get('elevation_m'), 'head_m': n.get('fixed_head_m')}
        elif n['node_role'] == 'tank':
            t = tanks.get(n.get('served_asset_id')) or {}
            out['distribution']['tanks'][nm] = {'elevation_m': n.get('elevation_m'), 'head_m': t.get('operating_head_m')}
        elif n['node_role'] == 'demand':
            z = zones.get(n.get('served_asset_id')) or {}
            cat = z.get('demand_category')
            out['distribution']['service_nodes'][nm] = {'elevation_m': n.get('elevation_m'),
                                                        'flow': {'municipal': 'municipal_service', 'industrial': 'industrial_service'}.get(cat),
                                                        'share': share(n.get('served_asset_id'), cat), 'pressure_band': 'municipal'}
    for p in pipes:
        a, b = name(p.get('from_node_id')), name(p.get('to_node_id'))
        if a is None or b is None:
            continue
        to = nodes.get(p['to_node_id']) or {}
        role = to.get('node_role')
        spec = {'length_m': p.get('length_m'), 'diameter_m': p.get('diameter_m'), 'hazen_williams_c': p.get('roughness_coefficient')}
        if role in ('treatment_inlet', 'tank_inlet', 'irrigation_offtake'):
            served = to.get('served_asset_id')
            s = slots.get(served)
            if role == 'treatment_inlet':
                fl = {'WTP001': 'municipal_withdrawal', 'ITP001': 'industrial_withdrawal'}.get(s)
                d = {'source': a, 'flow': fl}
            elif role == 'tank_inlet':
                t = tanks.get(served) or {}
                cat = t.get('service')
                d = {'source': a, 'flow': f'{cat}_treated', 'share': share(t.get('zone_id'), cat)}
            else:
                d = {'source': a, 'flow': 'agricultural_withdrawal', 'share': share(served, 'agricultural')}
            d.update({'elevation_m': to.get('elevation_m'), **spec, 'required_residual_m': to.get('required_residual_pressure_m')})
            out['transmission']['destinations'][b] = d
        else:
            out['distribution']['pipes'].append({'id': f'{a}-{b}', 'from': a, 'to': b, **spec})
    # service storage (DR-002 aggregate tanks)
    ss = {'status': 'project upload', 'note': 'Aggregate service-tank storage per water service (from service_tanks.csv).'}
    for svc in ('municipal', 'industrial'):
        ts = sorted((t for t in tanks.values() if t.get('service') == svc), key=lambda t: slots.get(t['asset_id'], ''))
        if not ts:
            continue
        capacity = sum(t.get('capacity_m3') or 0 for t in ts)
        init = sum(t.get('initial_volume_m3') or 0 for t in ts)
        tf = _same(ctx, [t.get('target_fraction') for t in ts], 'Tank target fractions', '04_water_distribution/service_tanks.csv', 'target_fraction')
        rf = _same(ctx, [t.get('reserve_fraction') for t in ts], 'Tank reserve fractions', '04_water_distribution/service_tanks.csv', 'reserve_fraction')
        ss[svc] = {'tanks': [slots.get(t['asset_id']) for t in ts], 'capacity_m3': capacity or None,
                   'initial_fraction': init / capacity if capacity else None, 'target_fraction': tf, 'reserve_fraction': rf,
                   'note': f'{len(ts)} {svc} service tank(s)'}
    out['service_storage'] = ss
    expected = {'WTP001_IN', 'ITP001_IN'} | {f'SRV{i:03}_IN' for i in range(1, 6)}
    missing = sorted(expected - set(out['transmission']['destinations']))
    if missing:
        ctx.err('L6', f'Water transmission incomplete: no pipe reaches {", ".join(missing)}', '04_water_distribution/pipes.csv',
                action='Each treatment plant and service tank needs an inlet node fed by a pipe')
    return out


def _electrical(ctx, slots, hg_en, loads):
    buses = ctx.rows('03_electrical/buses.csv')
    lines = ctx.rows('03_electrical/transmission_lines.csv')
    trs = ctx.rows('03_electrical/transformers.csv')
    gc = ctx.doc('03_electrical/grid_connection.json') or {}
    bus_name = {}
    dist_i = 0
    for b in buses:
        r = b.get('bus_role')
        if r == 'grid':
            bus_name[b['asset_id']] = 'GRD001'
        elif r == 'pooling':
            bus_name[b['asset_id']] = 'BUS001'
        elif r == 'regional':
            bus_name[b['asset_id']] = 'BUS002'
        elif r == 'distribution':
            dist_i += 1
            bus_name[b['asset_id']] = f'DIST{dist_i}_LV'
    for t in trs:
        if t.get('transformer_role') == 'distribution':
            for b in buses:
                if b['asset_id'] == t.get('hv_bus_id') and b.get('bus_role') == 'terminal':
                    bus_name[b['asset_id']] = f'{slots.get(t["asset_id"])}_HV'
    n = lambda bid: bus_name.get(bid)
    out = {'schema_version': '1.0.0', 'dataset_version': 'project', 'provenance': 'project_upload', 'status': 'project upload',
           'description': 'Compiled from buses, transformers, transmission_lines and electrical_loads (used only by optional AC verification).',
           'solver': deepcopy(hg_en['solver']), 'slack': {'bus': 'GRD001', 'vm_pu': 1.0, 'va_degree': 0.0},
           'buses': [{'id': n(b['asset_id']), 'vn_kv': (b.get('nominal_voltage_v') or 0) / 1000 or None, 'asset_code': None, 'note': b['asset_id']}
                     for b in buses if b.get('bus_role') != 'terminal' and n(b['asset_id'])],
           'lines': [{'id': f"{n(l.get('from_bus_id'))}-{n(l.get('to_bus_id'))}", 'from_bus': n(l.get('from_bus_id')), 'to_bus': n(l.get('to_bus_id')),
                      'length_km': (l.get('length_m') or 0) / 1000 or None, 'r_ohm_per_km': l.get('resistance_ohm_per_km'),
                      'x_ohm_per_km': l.get('reactance_ohm_per_km'), 'c_nf_per_km': l.get('capacitance_nf_per_km'),
                      'max_i_ka': (l.get('max_current_a') or 0) / 1000 or None} for l in lines],
           'transformers': [{'id': slots.get(t['asset_id']), 'asset_code': f"HG001-P3-{slots.get(t['asset_id'])}", 'hv_bus': n(t.get('hv_bus_id')),
                             'lv_bus': n(t.get('lv_bus_id')), 'sn_mva': (t.get('rated_capacity_va') or 0) / 1e6 or None,
                             'vn_hv_kv': (t.get('hv_voltage_v') or 0) / 1000 or None, 'vn_lv_kv': (t.get('lv_voltage_v') or 0) / 1000 or None,
                             'vk_percent': t.get('impedance_pct'), 'vkr_percent': t.get('resistance_pct'),
                             'pfe_kw': (t.get('no_load_loss_w') / 1000) if t.get('no_load_loss_w') is not None else None,
                             'i0_percent': t.get('no_load_current_pct')} for t in sorted(trs, key=lambda t: slots.get(t['asset_id'], ''))],
           'transformer_hv_terminals': [{'id': n(b['asset_id']), 'vn_kv': (b.get('nominal_voltage_v') or 0) / 1000 or None, 'note': b['asset_id']}
                                        for b in buses if b.get('bus_role') == 'terminal'],
           'tie_switch': deepcopy(hg_en['tie_switch']),
           'generators': {'hydro': {'bus': 'BUS001', 'power_factor': None}, 'solar': {'bus': 'BUS001', 'power_factor': None}},
           'loads': {}}
    for b in out['buses']:
        if b['id'] in ('GRD001',):
            b['asset_code'] = 'HG001-P3-GRD001'
        if b['id'] in ('BUS001', 'BUS002'):
            b['asset_code'] = f"HG001-P3-{b['id']}"
    for l in loads:
        c = l.get('category')
        if not c:
            continue
        e = out['loads'].setdefault(c, {'split': {}, 'power_factor': l.get('power_factor')})
        e['split'][n(l.get('bus_id'))] = e['split'].get(n(l.get('bus_id')), 0) + (l.get('average_active_power_w') or 1)
    for c, e in out['loads'].items():
        tot = sum(e['split'].values())
        e['split'] = {k: v / tot for k, v in e['split'].items()}
    for c in (*PROFILED, *PUMPING_CATEGORIES):
        if c not in out['loads']:
            ctx.err('L5', f'No electrical load row for category {c}', '03_electrical/electrical_loads.csv', 'category',
                    'Add one row per category (pumping categories with empty power columns)')
    if gc.get('bus_id') and n(gc['bus_id']) != 'GRD001':
        ctx.err('L5', 'grid_connection.bus_id must be the bus with bus_role = grid', '03_electrical/grid_connection.json', 'bus_id')
    return out


def _scenarios(ctx, slots, hg_scn):
    scn = ctx.doc('08_simulation/scenarios.json') or []
    events = ctx.rows('08_simulation/events.csv')
    out = []
    for s in scn if isinstance(scn, list) else []:
        evs = []
        for e in events:
            if e.get('scenario_id') != s.get('scenario_id'):
                continue
            target = slots.get(e.get('target_asset_id'))
            want = EVENT_SLOT_PREFIX.get(e.get('event_type'))
            if not target or not want or not target.startswith(want):
                ctx.err('L5', f"Event {e.get('event_id')}: {e.get('event_type')} cannot target {e.get('target_asset_id')}", '08_simulation/events.csv', 'target_asset_id')
                continue
            phase = {'TRB': 2, 'PMP': 4, 'GRD': 3, 'TRF': 3, 'MZN': 4}[want]
            evs.append({'event_type': e['event_type'], 'target_asset_code': f'HG001-P{phase}-{target}', 'start_offset_h': e.get('start_hour'),
                        'duration_h': e.get('duration_hours'), 'parameters': {'leak_m3_s': e['leak_m3_s']} if e.get('leak_m3_s') is not None else {}})
        item = {'scenario_id': s.get('scenario_id'), 'name': s.get('name'), 'mandatory': bool(s.get('mandatory', False)),
                'implementation_status': s.get('implementation_status', 'project'), 'duration_hours': s.get('duration_hours'),
                'default_start_utc': s.get('default_start_utc'), 'initial_state': s.get('initial_state') or {},
                'demand_overrides': s.get('demand_overrides') or {}, 'physical_events': evs, 'sensor_events': s.get('sensor_events') or [],
                'expected_behaviour': s.get('expected_behaviour') or ''}
        try:
            from ..simulation.settings import Scenario
            Scenario.model_validate(item)
        except Exception as e:  # noqa: BLE001
            ctx.err('L2', f"Scenario {s.get('scenario_id')}: {str(e).splitlines()[0][:200]}", '08_simulation/scenarios.json')
        out.append(item)
    if not out:
        ctx.err('L2', 'At least one scenario is required', '08_simulation/scenarios.json')
    return {'schema_version': '1.0.0', 'environment_ref': 'project', 'event_offsets': hg_scn['event_offsets'], 'scenarios': out}


def _registry(ctx, slots, geography, project_code):
    """Project registry in the engine's asset contract; asset_code = engine slot, name/source id from the kit."""
    from shapely.geometry import Point, shape, mapping
    from shapely.ops import transform as stransform
    crs = geography.get('horizontal_crs') or 'EPSG:32643'
    t = _transformer('EPSG:4326', crs)
    proj = lambda g: stransform(lambda x, y, z=None: t.transform(x, y), g)
    ns = geography['uuid_namespace']
    from uuid import UUID
    ident = lambda key: str(uuid5(UUID(ns), f'{project_code}/{key}'))
    assets = ctx.rows('00_common/assets.csv')
    phase_of = {a['asset_id']: a.get('phase_id') for a in assets}
    sens = ctx.rows('00_common/sensors.csv')
    for a in assets:
        if a.get('asset_type') == 'monitoring_station' and not phase_of.get(a['asset_id']):
            m = next((s['asset_id'] for s in sens if s.get('station_id') == a['asset_id']), None)
            phase_of[a['asset_id']] = phase_of.get(m) or 1
    full = {a['asset_id']: f"HG001-P{phase_of[a['asset_id']] or 1}-{slots[a['asset_id']]}" for a in assets if a.get('asset_id') in slots}
    polys = {}
    for path, key in (('01_watershed/catchments.geojson', 'catchment_id'), ('02_generation/solar_blocks.geojson', 'asset_id'),
                      ('04_water_distribution/irrigation_zones.geojson', 'asset_id'), ('02_generation/penstocks.geojson', 'asset_id'),
                      ('04_water_distribution/pipelines.geojson', 'asset_id')):
        for f in (ctx.doc(path) or {}).get('features', []):
            k = (f.get('properties') or {}).get(key)
            if k and f.get('geometry'):
                polys[k] = proj(shape(f['geometry']))
    res = {r['asset_id']: r for r in ctx.rows('01_watershed/reservoirs.csv')}
    design = _design_parameters(ctx)
    out_assets = []
    for a in assets:
        aid = a.get('asset_id')
        if aid not in full or a.get('longitude_deg') is None or a.get('latitude_deg') is None:
            continue
        g = polys.get(aid)
        if g is None:
            p = proj(Point(a['longitude_deg'], a['latitude_deg']))
            if aid in res and res[aid].get('capacity_m3'):
                curve = [c for c in ctx.rows('01_watershed/reservoir_curves.csv') if c.get('reservoir_id') == aid]
                area = max((c.get('area_m2') or 0 for c in curve), default=0)
                g = p.buffer(math.sqrt(area / math.pi), 64) if area else p
            else:
                g = p
        phase = phase_of[aid] or 1
        kind = {'catchment': 'catchment', 'reservoir': 'reservoir', 'turbine': 'turbine', 'pump': 'pump', 'transformer': 'transformer',
                'solar_block': 'solar', 'bus': 'bus', 'grid_connection': 'grid', 'feeder': 'feeder', 'pipeline': 'pipe', 'penstock': 'pipe',
                'treatment_plant': 'treatment', 'service_tank': 'tank', 'demand_zone': 'consumer', 'monitoring_station': 'monitoring_station',
                'hydropower_plant': 'facility', 'solar_plant': 'facility', 'substation': 'facility', 'pump_station': 'facility',
                'spillway': 'spillway'}.get(a.get('asset_type'), 'equipment')
        out_assets.append({'asset_id': ident(full[aid]), 'asset_code': full[aid], 'case_id': project_code, 'phase_id': phase,
                           'parent_asset_id': ident(full[a['parent_asset_id']]) if a.get('parent_asset_id') in full else None,
                           'asset_type': kind, 'name': a.get('asset_name') or aid,
                           'geometry': _round_geom(mapping(g), 3), 'horizontal_crs': crs,
                           'elevation_m': float(a['elevation_m']) if a.get('elevation_m') is not None else 0.0,
                           'vertical_datum_id': geography.get('vertical_datum_id') or 'project',
                           'design_parameters': {**design.get(aid, {}), 'source_asset_id': aid},
                           'criticality': 'high' if kind in ('reservoir', 'turbine', 'pump', 'transformer') else 'medium',
                           'model_ref': None, 'simulation_ref': full[aid], 'provenance': 'synthetic_generated' if a.get('data_provenance') == 'synthetic' else 'measured' if a.get('data_provenance') == 'measured' else 'synthetic_assumed',
                           'schema_version': '1.0.0', 'dataset_version': f'{project_code}-assets', 'ports': []})
    by_code = {a['asset_code']: a for a in out_assets}
    kinds = {'hydraulic': 'hydraulic_connects', 'electrical': 'electrical_connects', 'mechanical': 'mechanical_connects',
             'monitoring': 'monitors', 'containment': 'contains'}
    domains = {'hydraulic_connects': 'water', 'electrical_connects': 'power', 'mechanical_connects': 'shaft', 'monitors': 'signal'}
    edges = []
    for c in ctx.rows('00_common/connections.csv'):
        s, d = full.get(c.get('from_asset_id')), full.get(c.get('to_asset_id'))
        k = kinds.get(c.get('connection_type'))
        if not s or not d or not k or s not in by_code or d not in by_code:
            continue
        pre = domains.get(k)
        edges.append({'connection_id': ident(f'{k}/{s}/{d}'), 'source_asset_id': ident(s), 'source_port_id': pre + '_out' if pre else None,
                      'target_asset_id': ident(d), 'target_port_id': pre + '_in' if pre else None, 'connection_type': k,
                      'directionality': 'directed', 'design_parameters': {'routing': 'project'}, 'provenance': 'synthetic_generated'})
    port_domain = {'water': 'hydraulic', 'power': 'electrical', 'shaft': 'mechanical', 'signal': 'monitoring'}
    by_uuid = {a['asset_id']: a for a in out_assets}
    for e in edges:
        for side in ('source', 'target'):
            p = e[side + '_port_id']
            if p:
                a = by_uuid[e[side + '_asset_id']]
                if p not in {v['port_id'] for v in a['ports']}:
                    a['ports'].append({'port_id': p, 'domain': port_domain[p.split('_')[0]]})
    sensors = []
    for s in sens:
        mon = full.get(s.get('asset_id'))
        st = full.get(s.get('station_id')) or mon
        if not mon or not st:
            continue
        sensors.append({'sensor_id': ident(f"{st}/{s.get('metric')}"), 'station_asset_id': ident(st), 'monitored_asset_id': ident(mon),
                        'metric_code': s.get('metric'), 'unit': s.get('unit'), 'sampling_interval_s': int(s.get('sampling_interval_s') or 3600),
                        'provenance': 'synthetic_assumed', 'schema_version': '1.0.0'})
    return {'assets': out_assets, 'connections': edges, 'sensors': sensors,
            'source_ids': {full[k]: k for k in full}}


def _design_parameters(ctx):
    d = {}
    put = lambda aid, **kw: d.setdefault(aid, {}).update({k: v for k, v in kw.items() if v is not None})
    for r in ctx.rows('01_watershed/reservoirs.csv'):
        put(r['asset_id'], capacity_m3=r.get('capacity_m3'))
    for r in ctx.rows('02_generation/turbines.csv'):
        put(r['asset_id'], rated_power_w=r.get('rated_power_w'), max_flow_m3_s=r.get('max_flow_m3_s'))
    for r in ctx.rows('02_generation/solar_modules.csv'):
        put(r['solar_block_id'], dc_capacity_w=(r.get('module_count') or 0) * (r.get('module_rated_power_w') or 0))
    for r in ctx.rows('03_electrical/transformers.csv'):
        put(r['asset_id'], rating_va=r.get('rated_capacity_va'))
    for r in ctx.rows('04_water_distribution/pumps.csv'):
        put(r['asset_id'], rated_power_w=r.get('rated_power_w'), max_flow_m3_s=r.get('max_flow_m3_s'))
    for r in ctx.rows('04_water_distribution/treatment_plants.csv'):
        put(r['asset_id'], capacity_m3_day=r.get('capacity_m3_day'))
    for r in ctx.rows('04_water_distribution/service_tanks.csv'):
        put(r['asset_id'], capacity_m3=r.get('capacity_m3'))
    for r in ctx.rows('04_water_distribution/demand_zones.csv'):
        put(r['asset_id'], population=r.get('population'), facility_count=r.get('facility_count'), area_m2=r.get('area_m2'))
    for r in ctx.rows('01_watershed/catchment_parameters.csv'):
        put(r['catchment_id'], area_m2=r.get('area_m2'))
    gc = ctx.doc('03_electrical/grid_connection.json') or {}
    if gc.get('asset_id'):
        put(gc['asset_id'], import_limit_w=gc.get('import_limit_w'), export_limit_w=gc.get('export_limit_w'))
    # Plant-level solar capacity (as HG-001's SPP001): DC from the modules, AC from the inverters.
    mods, inv = ctx.rows('02_generation/solar_modules.csv'), ctx.rows('02_generation/inverters.csv')
    for plant in (a['asset_id'] for a in ctx.rows('00_common/assets.csv') if a.get('asset_type') == 'solar_plant' and a.get('asset_id')):
        put(plant, dc_capacity_w=sum((m.get('module_count') or 0) * (m.get('module_rated_power_w') or 0) for m in mods) or None,
            ac_capacity_w=sum(i.get('ac_rating_w') or 0 for i in inv) or None)
    return d


SLOT_RE = re.compile(r'^HG001-P[1-4]-([A-Z]{3}\d{3})$')
