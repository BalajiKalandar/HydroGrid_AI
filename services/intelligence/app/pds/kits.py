"""D3 kits: blank/populated templates, HG-001 export, HG-003 design, data dictionary, invalid fixtures, ZIP/XLSX writers."""
import copy
import csv
import io
import json
import zipfile
from functools import lru_cache

from .catalogue import DATASETS, KIT_ROOT, SCHEMA_VERSION, catalogue
from .bundle import export_hg001


# ---------------------------------------------------------------------------------------------------------
# HG-003: a different synthetic design (provisional targets from the specification §7)
# ---------------------------------------------------------------------------------------------------------
HG003_TARGETS = {'catchment_m2': 90e6, 'upper_m3': 45e6, 'lower_m3': 6e6, 'hydro_units_w': 4e6, 'fpv_blocks': 6,
                 'return_pump_w': 3e6, 'main_transformer_va': 20e6, 'population': 30000}
SHIFT = {'lon': 0.62, 'lat': -0.93, 'scale': 0.8, 'dz': -120.0}


def _remap_strings(obj, mapping):
    if isinstance(obj, str):
        return mapping.get(obj, obj)
    if isinstance(obj, list):
        return [_remap_strings(v, mapping) for v in obj]
    if isinstance(obj, dict):
        return {k: _remap_strings(v, mapping) for k, v in obj.items()}
    return obj


def _move(lon, lat, anchor):
    return (round(anchor[0] + SHIFT['lon'] + (lon - anchor[0]) * SHIFT['scale'], 7),
            round(anchor[1] + SHIFT['lat'] + (lat - anchor[1]) * SHIFT['scale'], 7))


def _move_geom(g, anchor):
    from .bundle import _geom_map
    return _geom_map(g, lambda x, y: _move(x, y, anchor))


def _dem_hg003(data):
    import numpy as np
    import rasterio
    from rasterio.io import MemoryFile
    from rasterio.warp import transform as wtransform
    with MemoryFile(data) as mem, mem.open() as src:
        band = src.read(1)
        profile = src.profile.copy()
        tr = src.transform
        # shift the raster origin by the same geographic offset used for the assets (approximately, in metres)
        x0, y0 = tr.c, tr.f
        lon, lat = wtransform(src.crs, 'EPSG:4326', [x0], [y0])
        nx, ny = wtransform('EPSG:4326', src.crs, [lon[0] + SHIFT['lon']], [lat[0] + SHIFT['lat']])
        new = rasterio.Affine(tr.a * SHIFT['scale'], tr.b, nx[0], tr.d, tr.e * SHIFT['scale'], ny[0])
        nodata = profile.get('nodata')
        out = np.where(band == nodata, band, band + SHIFT['dz']) if nodata is not None else band + SHIFT['dz']
    profile.update(transform=new)
    with MemoryFile() as mem:
        with mem.open(**profile) as dst:
            dst.write(out.astype(profile['dtype']), 1)
            dst.update_tags(provenance='synthetic_generated', note='HG-003 synthetic terrain derived from HG-001 terrain (shifted, scaled, lowered)')
        return mem.read()


def hg003_kit():
    kit = copy.deepcopy(export_hg001())
    anchor = kit['manifest.json']['anchor_lon_lat']
    T = HG003_TARGETS
    drop = {f'HG001-P2-FPV{i:03}' for i in range(T['fpv_blocks'] + 1, 11)} | {'HG001-P4-AZN004', 'HG001-P4-AZN005'}
    drop_nodes = {'AZN004', 'AZN005'}
    # ---- remove dropped equipment everywhere ----
    kit['00_common/assets.csv'] = [a for a in kit['00_common/assets.csv'] if a['asset_id'] not in drop]
    kit['00_common/connections.csv'] = [c for c in kit['00_common/connections.csv'] if c['from_asset_id'] not in drop and c['to_asset_id'] not in drop]
    kit['00_common/sensors.csv'] = [s for s in kit['00_common/sensors.csv'] if s['asset_id'] not in drop]
    for p in ('02_generation/solar_blocks.geojson', '04_water_distribution/irrigation_zones.geojson'):
        kit[p]['features'] = [f for f in kit[p]['features'] if f['properties']['asset_id'] not in drop]
    kit['02_generation/solar_modules.csv'] = [m for m in kit['02_generation/solar_modules.csv'] if m['solar_block_id'] not in drop]
    kit['02_generation/inverters.csv'] = [i for i in kit['02_generation/inverters.csv'] if i['solar_block_id'] not in drop]
    kit['04_water_distribution/demand_zones.csv'] = [z for z in kit['04_water_distribution/demand_zones.csv'] if z['asset_id'] not in drop]
    kit['04_water_distribution/water_demand.csv'] = [w for w in kit['04_water_distribution/water_demand.csv'] if w['demand_node_id'] not in drop]
    kit['04_water_distribution/water_nodes.csv'] = [n for n in kit['04_water_distribution/water_nodes.csv'] if n['asset_id'] not in drop_nodes]
    kit['04_water_distribution/pipes.csv'] = [p for p in kit['04_water_distribution/pipes.csv'] if p['to_node_id'] not in drop_nodes]
    # ---- watershed ----
    cat_scale = T['catchment_m2'] / sum(r['area_m2'] for r in kit['01_watershed/catchment_parameters.csv'])
    for r in kit['01_watershed/catchment_parameters.csv']:
        r['area_m2'] = round(r['area_m2'] * cat_scale)
        r['soil_capacity_mm'] = 130
        r['surface_response_hours'] = 5
    for r in kit['01_watershed/weather.csv']:
        r['rainfall_mm'] *= 0.85            # a drier site
        r['air_temperature_c'] = round(r['air_temperature_c'] + 1.5, 3)
    scale = {'HG001-P1-RES001': T['upper_m3'] / 1e8, 'HG001-P1-RES002': T['lower_m3'] / 1e7}
    for r in kit['01_watershed/reservoirs.csv']:
        f = scale[r['asset_id']]
        for k in ('capacity_m3', 'min_storage_m3', 'initial_storage_m3', 'normal_min_storage_m3', 'normal_max_storage_m3', 'pumping_cutoff_storage_m3'):
            r[k] = round(r[k] * f)
        r['environmental_release_m3_s'] = 0.3 if r['reservoir_role'] == 'lower' else 0.0
    for c in kit['01_watershed/reservoir_curves.csv']:
        f = scale[c['reservoir_id']]
        c['storage_m3'] *= f
        c['area_m2'] *= f
    ini = kit['08_simulation/initial_conditions.json']
    ini['upper_storage_m3'] = round(ini['upper_storage_m3'] * scale['HG001-P1-RES001'])
    ini['lower_storage_m3'] = round(ini['lower_storage_m3'] * scale['HG001-P1-RES002'])
    d = kit['08_simulation/dispatch_config.json']
    d['seasonal_upper_target_m3'] = [round(v * scale['HG001-P1-RES001']) for v in d['seasonal_upper_target_m3']]
    d['hybrid_storage_band_m3'] = round(d['hybrid_storage_band_m3'] * scale['HG001-P1-RES001'])
    for s in kit['08_simulation/scenarios.json']:
        st = s.get('initial_state') or {}
        if st.get('upper_storage_m3'):
            st['upper_storage_m3'] = round(st['upper_storage_m3'] * scale['HG001-P1-RES001'])
        if st.get('lower_storage_m3'):
            st['lower_storage_m3'] = round(st['lower_storage_m3'] * scale['HG001-P1-RES002'])
    # ---- generation ----
    hf = T['hydro_units_w'] / 6e6
    for t in kit['02_generation/turbines.csv']:
        t['rated_power_w'] = T['hydro_units_w']
        for k in ('rated_flow_m3_s', 'min_flow_m3_s', 'max_flow_m3_s'):
            t[k] = round(t[k] * hf, 3)
        t['turbine_type'] = 'kaplan'
    kit['02_generation/hydropower_plants.csv'][0]['installed_capacity_w'] = 2 * T['hydro_units_w']
    for p in kit['02_generation/penstocks.csv']:
        p['reference_flow_m3_s'] = round(p['reference_flow_m3_s'] * hf, 3)
        p['length_m'] = round(p['length_m'] * SHIFT['scale'], 1)
    for i in kit['02_generation/inverters.csv']:
        i['ac_rating_w'] = 800000.0
    for r in kit['02_generation/solar_weather.csv']:
        r['air_temperature_c'] = round(r['air_temperature_c'] + 1.5, 3)
    # ---- electrical ----
    for t in kit['03_electrical/transformers.csv']:
        t['rated_capacity_va'] = T['main_transformer_va'] if t['transformer_role'] == 'main' else 7.5e6
    gc = kit['03_electrical/grid_connection.json']
    gc['import_limit_w'], gc['export_limit_w'] = 10e6, 16e6
    for l in kit['03_electrical/transmission_lines.csv']:
        l['length_m'] = round(l['length_m'] * SHIFT['scale'], 1)
    ef = T['population'] / 50000
    for l in kit['03_electrical/electrical_loads.csv']:
        if l['average_active_power_w'] is not None:
            l['average_active_power_w'] *= ef
            l['peak_active_power_w'] *= ef
    for r in kit['03_electrical/electrical_demand.csv']:
        r['active_power_w'] *= ef
    # ---- water ----
    rp = kit['04_water_distribution/return_pumping.json']
    pf = T['return_pump_w'] / 5e6
    for p in kit['04_water_distribution/pumps.csv']:
        p['rated_power_w'] = T['return_pump_w']
        p['rated_flow_m3_s'] = p['max_flow_m3_s'] = round(p['max_flow_m3_s'] * pf, 3)
    rp['reference_flow_m3_s'] = round(rp['reference_flow_m3_s'] * pf, 3)
    for z in kit['04_water_distribution/demand_zones.csv']:
        if z['demand_category'] == 'municipal':
            z['population'] = T['population'] // 4
            z['households'] = T['population'] // 16
        elif z['demand_category'] == 'industrial':
            z['facility_count'] = 6
    for w in kit['04_water_distribution/water_demand.csv']:
        w['demand_m3_s'] *= ef
    for p in kit['04_water_distribution/treatment_plants.csv']:
        p['capacity_m3_day'] = round(p['capacity_m3_day'] * ef)
        if p['design_output_m3_day']:
            p['design_output_m3_day'] = round(p['design_output_m3_day'] * ef, 3)
    for t in kit['04_water_distribution/service_tanks.csv']:
        t['capacity_m3'] = round(t['capacity_m3'] * ef)
        t['initial_volume_m3'] = round(t['initial_volume_m3'] * ef, 3)
    for p in kit['04_water_distribution/pipes.csv']:
        p['length_m'] = round(p['length_m'] * SHIFT['scale'], 1)
    # ---- geometry and elevations ----
    for a in kit['00_common/assets.csv']:
        a['longitude_deg'], a['latitude_deg'] = _move(a['longitude_deg'], a['latitude_deg'], anchor)
        if a['elevation_m'] is not None:
            a['elevation_m'] = round(a['elevation_m'] + SHIFT['dz'], 3)
    for p, v in kit.items():
        if p.endswith('.geojson'):
            for f in v['features']:
                f['geometry'] = _move_geom(f['geometry'], anchor)
    for n in kit['04_water_distribution/water_nodes.csv']:
        n['elevation_m'] = round(n['elevation_m'] + SHIFT['dz'], 3)
        if n['fixed_head_m'] is not None:
            n['fixed_head_m'] = round(n['fixed_head_m'] + SHIFT['dz'], 3)
    for t in kit['04_water_distribution/service_tanks.csv']:
        t['elevation_m'] = round(t['elevation_m'] + SHIFT['dz'], 3)
        t['operating_head_m'] = round(t['operating_head_m'] + SHIFT['dz'], 3)
    for c in kit['01_watershed/reservoir_curves.csv']:
        c['elevation_m'] += SHIFT['dz']
    for r in kit['01_watershed/reservoirs.csv']:
        for k in ('crest_elevation_m', 'flood_elevation_m'):
            if r[k] is not None:
                r[k] += SHIFT['dz']
    kit['01_watershed/dem.tif'] = _dem_hg003(kit['01_watershed/dem.tif'])
    # ---- assumptions: scale the size-dependent ones, keep them unapproved ----
    for a in kit['00_common/assumptions.json']:
        a['justification'] = 'Provisional HG-003 design assumption (synthetic); requires approval'
        if a['parameter'] == 'case.json:solar.planning_area_m2':
            a['value'] = 120000
        elif a['parameter'] == 'case.json:solar.annual_screening_wh':
            a['value'] = 9e9
        elif a['parameter'] == 'case.json:provisional.lower_local_land_catchment_m2':
            a['value'] = round(a['value'] * 0.6)
        elif a['parameter'] == 'case.json:provisional.distribution_head_m':
            a['value'] = a['value']
    # ---- new identities: every HG-001 ID becomes an HG-003 ID ----
    ids = {}
    for a in kit['00_common/assets.csv']:
        old = a['asset_id']
        ids[old] = 'H3-' + old.split('-', 1)[1]          # e.g. HG001-P2-TRB001 → H3-P2-TRB001
    for nid in [n['asset_id'] for n in kit['04_water_distribution/water_nodes.csv']]:
        ids.setdefault(nid, 'H3N-' + nid.replace('_', '-'))
    for b in kit['03_electrical/buses.csv']:
        ids.setdefault(b['asset_id'], 'H3B-' + b['asset_id'].replace('_', '-'))
    for p in list(kit):
        if p.endswith('.tif') or p == 'README.md':
            continue
        kit[p] = _remap_strings(kit[p], ids)
    for s in kit['00_common/sensors.csv']:
        st, _, metric = s['sensor_id'].partition('/')
        s['sensor_id'] = f'{ids.get(st, st)}/{metric}'
    for a in kit['00_common/assets.csv']:
        a['asset_name'] = a['asset_name'].replace('Upper reservoir', 'Kalu upper reservoir').replace('Lower reservoir', 'Kalu lower reservoir')
    kit['manifest.json'].update({'project_code': 'HG-003', 'project_name': 'HG-003 Kalu valley integrated water-energy design (synthetic)',
                                 'anchor_lon_lat': [round(anchor[0] + SHIFT['lon'], 6), round(anchor[1] + SHIFT['lat'], 6)],
                                 'source': 'Synthetic HG-003 design generated by HydroGrid (provisional targets HG-PDS §7); not surveyed.'})
    kit['00_common/study_area.geojson']['features'][0]['properties']['name'] = 'HG-003 engineering extent'
    kit['README.md'] = (f'# HydroGrid Project Data Kit — HG-003\n\nHG-PDS v{SCHEMA_VERSION}. Synthetic second design to prove '
                        'generalisation: 90 km² catchment, 45/6 MCM reservoirs, 2 × 4 MW hydro, 6 MWp FPV, 2 × 3 MW return pumps, '
                        '20 MVA main transformer, 30,000 people, 3 irrigation zones. Targets are provisional, not engineering approval.\n').encode()
    return kit


# ---------------------------------------------------------------------------------------------------------
# Writers
# ---------------------------------------------------------------------------------------------------------
def _csv(rows, columns):
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator='\n')
    w.writerow(columns)
    for r in rows:
        w.writerow(['' if r.get(c) is None else (repr(r[c]) if isinstance(r[c], float) else r[c]) for c in columns])
    return buf.getvalue().encode()


def kit_files(kit):
    """Kit dict → {relative path: bytes} using the catalogue column order."""
    spec = {d['path']: d for d in DATASETS}
    out = {}
    for path, v in kit.items():
        d = spec.get(path)
        if isinstance(v, bytes):
            out[path] = v
        elif d and d['format'] == 'table':
            out[path] = _csv(v, [c['name'] for c in d['columns']])
        else:
            out[path] = json.dumps(v, indent=1, ensure_ascii=False).encode()
    out['data_dictionary.md'] = data_dictionary().encode()
    return out


def to_zip(files, root=KIT_ROOT):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        for path in sorted(files):
            info = zipfile.ZipInfo(f'{root}/{path}', date_time=(2025, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, files[path])
    return buf.getvalue()


def blank_kit():
    kit = {}
    for d in DATASETS:
        if d['format'] == 'table':
            kit[d['path']] = []
        elif d['format'] == 'json':
            js = d.get('json_schema') or {}
            if js.get('type') == 'array':
                kit[d['path']] = []
            else:
                kit[d['path']] = {k: None for k in js.get('required', [])}
        elif d['format'] == 'geojson':
            kit[d['path']] = {'type': 'FeatureCollection', 'features': []}
    kit['manifest.json'].update({'schema_version': SCHEMA_VERSION, 'geographic_crs': 'EPSG:4326', 'simulation_step_seconds': 3600,
                                 'enabled_phases': [1, 2, 3, 4]})
    kit['README.md'] = b'# HydroGrid Project Data Kit (blank)\n\nFill every R dataset; see data_dictionary.md.\n'
    return kit


def xlsx_workbook(kit=None):
    """Instructions + one sheet per table dataset, with units/required rows as comments and dropdowns for enums."""
    import openpyxl
    from openpyxl.comments import Comment
    from openpyxl.worksheet.datavalidation import DataValidation
    from openpyxl.utils import get_column_letter
    wb = openpyxl.Workbook()
    ins = wb.active
    ins.title = 'Instructions'
    for line in ['HydroGrid HG-PDS v1.0 tabular workbook', '',
                 'Each sheet is one dataset (sheet name = dataset ID). Row 1 holds the column names; hover a header for unit and rules.',
                 'Enter values only — formulas are rejected. Leave a cell empty for null. Timestamps: ISO 8601 UTC, e.g. 2025-06-01T00:00:00Z.',
                 'GeoJSON, GeoTIFF, JSON and documents are uploaded as separate files (or inside a ZIP kit).',
                 'This workbook normalises exactly like the equivalent CSV files; do not supply the same dataset twice.']:
        ins.append([line])
    for d in DATASETS:
        if d['format'] != 'table':
            continue
        ws = wb.create_sheet(d['dataset_id'][:31])
        cols = d['columns']
        ws.append([c['name'] for c in cols])
        for i, c in enumerate(cols, start=1):
            req = {True: 'required', False: 'optional'}.get(c['required'], f"conditional: {c.get('condition', '')}")
            text = f"{c['description'] or c['name']}\nType: {c['type']}" + (f"\nUnit: {c['unit']}" if c['unit'] else '') + f"\n{req}"
            if 'enum' in c:
                text += '\nOne of: ' + ', '.join(map(str, c['enum']))
            ws.cell(row=1, column=i).comment = Comment(text, 'HydroGrid')
            ws.column_dimensions[get_column_letter(i)].width = max(12, len(c['name']) + 2)
            if 'enum' in c and len(','.join(map(str, c['enum']))) < 250:
                dv = DataValidation(type='list', formula1='"' + ','.join(map(str, c['enum'])) + '"', allow_blank=True)
                ws.add_data_validation(dv)
                dv.add(f'{get_column_letter(i)}2:{get_column_letter(i)}5000')
        rows = (kit or {}).get(d['path']) or []
        for r in rows[:5000]:
            ws.append([r.get(c['name']) for c in cols])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def data_dictionary():
    c = catalogue()
    out = [f'# HG-PDS v{c["schema_version"]} data dictionary', '',
           'R = required, C = conditional, O = optional. Units are SI; efficiencies are fractions 0–1; timestamps ISO 8601 UTC; '
           'empty cells are explicit nulls (never zero). Network element IDs (buses, nodes, pipes, lines, loads, inverters) need '
           'not appear in assets.csv.', '', '## Supported topology (T1)', '']
    for k, v in c['topology_limits'].items():
        out.append(f'- **{k}**: {v}')
    out += ['', '## Asset types', '', '| asset_type | phase | engine role | description |', '|---|---|---|---|']
    for k, v in c['asset_types'].items():
        out.append(f"| {k} | {v['phase_id']} | {v['engine_role'] or '—'} | {v['description']} |")
    for d in c['datasets']:
        out += ['', f"## {d['path']} ({d['requirement']})", '', d['description']]
        if d['condition']:
            out.append(f"Condition: {d['condition']}")
        if d['engine_use']:
            out.append(f"Engine use: {d['engine_use']}")
        if d['columns']:
            out += ['', '| column | type | unit | required | rules | description |', '|---|---|---|---|---|---|']
            for col in d['columns']:
                rules = []
                for k in ('minimum', 'exclusive_minimum', 'maximum'):
                    if k in col:
                        rules.append(f"{k.replace('exclusive_', '>')}={col[k]}")
                if 'enum' in col:
                    rules.append('one of ' + ', '.join(map(str, col['enum'])))
                if col.get('references'):
                    rules.append('→ ' + col['references'])
                req = {True: 'R', False: 'O'}.get(col['required'], 'C: ' + (col.get('condition') or ''))
                out.append(f"| {col['name']} | {col['type']} | {col['unit'] or ''} | {req} | {'; '.join(rules)} | {col['description']} |")
        if d.get('json_schema'):
            out += ['', '```json', json.dumps(d['json_schema'], indent=1), '```']
    return '\n'.join(out) + '\n'


def invalid_fixtures():
    """Deliberately invalid kits/files that must be rejected (L1–L6)."""
    base = export_hg001()
    fx = {}
    k = copy.deepcopy(base)
    k['02_generation/turbines.csv'][0]['efficiency_fraction'] = 1.4
    fx['L2_efficiency_above_one'] = k
    k = copy.deepcopy(base)
    k['00_common/assets.csv'].append(dict(k['00_common/assets.csv'][0]))
    fx['L3_duplicate_asset_id'] = k
    k = copy.deepcopy(base)
    for a in k['00_common/assets.csv'][:3]:
        a['longitude_deg'], a['latitude_deg'] = a['latitude_deg'], a['longitude_deg']
    fx['L4_swapped_coordinates'] = k
    k = copy.deepcopy(base)
    k['02_generation/turbines.csv'][0]['rated_power_w'] = 60e6
    k['02_generation/turbines.csv'][1]['rated_power_w'] = 60e6
    fx['L5_turbine_rating_infeasible'] = k
    k = copy.deepcopy(base)
    trb1 = next(a for a in k['00_common/assets.csv'] if a['asset_id'] == 'HG001-P2-TRB001')
    for n in range(3, 6):  # five turbines: above the supported 1-4 (TOPOLOGY_LIMITS)
        k['02_generation/turbines.csv'].append(dict(k['02_generation/turbines.csv'][0], asset_id=f'HG001-P2-TRB{n:03}'))
        k['00_common/assets.csv'].append(dict(trb1, asset_id=f'HG001-P2-TRB{n:03}'))
    fx['L6_five_turbines_unsupported'] = k
    k = copy.deepcopy(base)
    del k['01_watershed/reservoirs.csv']
    fx['L2_missing_required_dataset'] = k
    raw = {
        'L1_traversal.zip': _zip_raw({'../evil.csv': b'a,b\n1,2\n'}),
        'L1_macro.xlsx': _zip_raw({'[Content_Types].xml': b'<x/>', 'xl/vbaProject.bin': b'\x00' * 10}),
        # Content checks need a real dataset name, otherwise the name check rejects them first.
        'L1_formula.zip': _zip_raw({f'{KIT_ROOT}/00_common/assets.csv': b'asset_id,asset_name\n=cmd|calc,x\n'}),
        'L1_not_utf8.zip': _zip_raw({f'{KIT_ROOT}/00_common/assets.csv': 'asset_id\nR\xe9servoir\n'.encode('latin-1')}),
        'L1_bomb.zip': _zip_raw({'00_common/assets.csv': b'0' * (5 * 1024 * 1024)}),
        'L1_executable.exe': b'MZ\x90\x00',
    }
    return fx, raw


def _zip_raw(entries):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        for n, b in entries.items():
            z.writestr(n, b)
    return buf.getvalue()


def with_units(kit, turbines, pumps):
    """Copy of a kit with extra turbine/generator and return-pump units cloned from unit 001 (rows, assets, connections)."""
    k = copy.deepcopy(kit)
    prefix = next(a['asset_id'] for a in k['00_common/assets.csv'] if a['asset_id'].endswith('-P2-TRB001'))[:-len('-P2-TRB001')]
    conns = k['00_common/connections.csv']
    next_id = max(int(c['connection_id'][1:]) for c in conns) + 1
    def add(src, new, dataset=None):
        nonlocal next_id
        if dataset:
            k[dataset].append(dict(next(r for r in k[dataset] if r['asset_id'] == src), asset_id=new))
        k['00_common/assets.csv'].append(dict(next(a for a in k['00_common/assets.csv'] if a['asset_id'] == src), asset_id=new))
        for c in [c for c in conns if src in (c['from_asset_id'], c['to_asset_id'])]:
            swap = {src: new, src.replace('TRB', 'GEN'): new.replace('TRB', 'GEN')} if 'TRB' in src else {src: new}
            row = dict(c, connection_id=f'C{next_id:04}', from_asset_id=swap.get(c['from_asset_id'], c['from_asset_id']),
                       to_asset_id=swap.get(c['to_asset_id'], c['to_asset_id']))
            if not any(r['from_asset_id'] == row['from_asset_id'] and r['to_asset_id'] == row['to_asset_id'] for r in conns):
                conns.append(row)
                next_id += 1
    for i in range(3, turbines + 1):
        add(f'{prefix}-P2-TRB001', f'{prefix}-P2-TRB{i:03}', '02_generation/turbines.csv')
        add(f'{prefix}-P2-GEN001', f'{prefix}-P2-GEN{i:03}')
    for i in range(3, pumps + 1):
        add(f'{prefix}-P4-PMP001', f'{prefix}-P4-PMP{i:03}', '04_water_distribution/pumps.csv')
        k['04_water_distribution/return_pumping.json']['pump_ids'].append(f'{prefix}-P4-PMP{i:03}')
    return k


@lru_cache(maxsize=4)
def package(kind):
    """Downloadable ZIPs: blank, hg001, hg003, invalid. Cached (deterministic)."""
    if kind == 'blank':
        files = kit_files(blank_kit())
        files['HydroGrid_tables.xlsx'] = xlsx_workbook()
        return to_zip(files)
    if kind == 'hg001':
        return to_zip(kit_files(export_hg001()))
    if kind == 'hg003':
        return to_zip(kit_files(hg003_kit()))
    if kind == 'invalid':
        fx, raw = invalid_fixtures()
        files = {}
        for name, kit in fx.items():
            files[f'{name}.zip'] = to_zip(kit_files(kit))
        files.update(raw)
        files['README.md'] = ('# Invalid fixtures\n\nEach file must be rejected or produce blocking findings at the layer in its name. '
                              'Used by acceptance tests; never upload to a real project.\n').encode()
        return to_zip(files, root='HydroGrid_invalid_fixtures')
    if kind == 'xlsx':
        return xlsx_workbook()
    if kind == 'xlsx-hg001':
        return xlsx_workbook(export_hg001())
    if kind == 'dictionary':
        return data_dictionary().encode()
    raise KeyError(kind)
