"""HG-PDS ingestion: L1 (file) and per-dataset L2/L3 checks; CSV and XLSX normalise identically.

Nothing here executes uploaded content: XLSX is read values-only (formulas are reported, never evaluated),
ZIPs are inspected entry by entry with size, ratio, count and path checks before any byte is decompressed.
"""
import csv
import io
import json
import math
import posixpath
import zipfile
from datetime import datetime, timezone

from .catalogue import BY_PATH, DATASETS, KIT_ROOT, LIMITS

MAX_FINDINGS_PER_FIELD = 5


def finding(layer, severity, message, dataset=None, record=None, field=None, action=None):
    return {'layer': layer, 'severity': severity, 'dataset': dataset, 'record': record, 'field': field,
            'message': message, 'action': action}


class Rejected(Exception):
    """Whole-file rejection (L1)."""


# ---- dataset resolution ---------------------------------------------------------------------------------
_BY_BASENAME = {}
for _d in DATASETS:
    _BY_BASENAME.setdefault(_d['path'].split('/')[-1], _d['path'])
_BY_ID = {d['dataset_id']: d['path'] for d in DATASETS if d['format'] == 'table'}


# HydroFlow C0.09: optional package extension. Schemas are versioned (hg-pds-hydro 0.1); uploads stay disabled until a
# sandboxed CAD parser and geometry validation exist. Recognised so that it never breaks a 58-dataset package.
HYDRO_EXTENSION = '09_hydrodynamics'


def kit_path(name):
    """Map an uploaded name or ZIP entry to a catalogue path; documents/images keep their folder path."""
    name = name.replace('\\', '/').lstrip('/')
    if name.startswith(KIT_ROOT + '/'):
        name = name[len(KIT_ROOT) + 1:]
    if name in BY_PATH:
        return name
    base = name.split('/')[-1]
    folder = name.split('/')[0] if '/' in name else ''
    ext = base.rsplit('.', 1)[-1].lower() if '.' in base else ''
    if folder in ('06_documents', '07_inspection') and base not in _BY_BASENAME:
        return name
    if base in _BY_BASENAME:
        return _BY_BASENAME[base]
    if base.lower() == 'dem.tiff':
        return '01_watershed/dem.tif'
    if ext in ('pdf', 'md', 'txt') and base != 'README.md':
        return '06_documents/' + base
    if ext in ('jpg', 'jpeg', 'png'):
        return '07_inspection/' + base
    return None


# ---- value parsing ---------------------------------------------------------------------------------------
def _ts(v):
    t = datetime.fromisoformat(str(v).strip().replace('Z', '+00:00'))
    if t.tzinfo is None or t.utcoffset().total_seconds() != 0:
        raise ValueError('timestamp must be UTC (suffix Z or +00:00)')
    return t.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _value(raw, spec):
    if raw is None or (isinstance(raw, str) and raw.strip() in ('', 'null', 'NULL')):
        return None
    t = spec['type']
    if isinstance(raw, str):
        raw = raw.strip()
    if t in ('number', 'integer'):
        if isinstance(raw, bool):
            raise ValueError('boolean is not a number')
        v = float(raw)
        if not math.isfinite(v):
            raise ValueError('not finite')
        if t == 'integer':
            if v != int(v):
                raise ValueError('not an integer')
            v = int(v)
        if 'minimum' in spec and v < spec['minimum']:
            raise ValueError(f"below minimum {spec['minimum']}")
        if 'exclusive_minimum' in spec and v <= spec['exclusive_minimum']:
            raise ValueError(f"must be greater than {spec['exclusive_minimum']}")
        if 'maximum' in spec and v > spec['maximum']:
            raise ValueError(f"above maximum {spec['maximum']}")
        return v
    if t == 'timestamp':
        if isinstance(raw, datetime):
            raw = raw.isoformat() + ('Z' if raw.tzinfo is None else '')
        return _ts(raw)
    if t == 'boolean':
        s = str(raw).lower()
        if s in ('true', '1', 'yes'):
            return True
        if s in ('false', '0', 'no'):
            return False
        raise ValueError('not a boolean')
    v = str(raw)
    if t == 'enum' and v not in spec['enum']:
        raise ValueError(f"must be one of {', '.join(map(str, spec['enum']))}")
    return v


def normalise_table(path, header, rows, source):
    """Rows (lists) → typed records with explicit nulls; returns (records, findings)."""
    d = BY_PATH[path]
    out, findings = [], []
    header = [str(h).strip() if h is not None else '' for h in header]
    cols = {c['name']: c for c in d['columns']}
    missing = [c for c, s in cols.items() if s['required'] is True and c not in header]
    for c in missing:
        findings.append(finding('L2', 'error', f'Required column "{c}" is missing', path, field=c,
                                action=f'Add the "{c}" column ({cols[c]["description"] or cols[c]["type"]})'))
    unknown = [h for h in header if h and h not in cols]
    if unknown:
        findings.append(finding('L2', 'warning', f'Unrecognised columns ignored: {", ".join(unknown[:10])}', path,
                                action='Remove them or check the spelling against the data dictionary'))
    if len(set(header)) != len(header):
        findings.append(finding('L2', 'error', 'Duplicate column names', path, action='Make every column name unique'))
    per_field = {}
    for n, row in enumerate(rows, start=2):
        if all(v is None or str(v).strip() == '' for v in row):
            continue
        rec, bad = {}, set()
        for i, h in enumerate(header):
            if h not in cols:
                continue
            raw = row[i] if i < len(row) else None
            try:
                rec[h] = _value(raw, cols[h])
            except (ValueError, TypeError) as e:
                rec[h] = None
                bad.add(h)
                per_field[h] = per_field.get(h, 0) + 1
                if per_field[h] <= MAX_FINDINGS_PER_FIELD:
                    findings.append(finding('L2', 'error', f'Invalid value {str(raw)[:40]!r}: {e}', path, n, h,
                                            f'Correct row {n} of {source}'))
        for c, s in cols.items():
            rec.setdefault(c, None)
            if s['required'] is True and rec[c] is None and c in header and c not in bad:
                key = c + '#null'
                per_field[key] = per_field.get(key, 0) + 1
                if per_field[key] <= MAX_FINDINGS_PER_FIELD:
                    findings.append(finding('L3', 'error', 'Required value is empty', path, n, c,
                                            f'Fill "{c}" in row {n}; HydroGrid never substitutes default values'))
        out.append(rec)
        if len(out) > LIMITS['max_table_rows']:
            raise Rejected(f'{path}: more than {LIMITS["max_table_rows"]} rows')
    for k, v in per_field.items():
        if v > MAX_FINDINGS_PER_FIELD:
            findings.append(finding('L2' if '#' not in k else 'L3', 'error',
                                    f'{v - MAX_FINDINGS_PER_FIELD} more problems in "{k.split("#")[0]}" not listed', path,
                                    field=k.split('#')[0]))
    # L3: duplicate keys
    if d['primary_key'] and not missing:
        seen = {}
        dup = 0
        for n, rec in enumerate(out, start=2):
            key = tuple(rec.get(k) for k in d['primary_key'])
            if None in key:
                continue
            if key in seen:
                dup += 1
                if dup <= MAX_FINDINGS_PER_FIELD:
                    findings.append(finding('L3', 'error', f'Duplicate key {key} (first at row {seen[key]})', path, n,
                                            '+'.join(d['primary_key']), 'Remove or merge the duplicate row'))
            else:
                seen[key] = n
    if not out:
        findings.append(finding('L3', 'error' if d['requirement'] == 'R' else 'warning', 'Table has no data rows', path,
                                action='Add at least one row'))
    return out, findings


# ---- format readers --------------------------------------------------------------------------------------
def _text(data, name):
    try:
        s = data.decode('utf-8')
    except UnicodeDecodeError:
        raise Rejected(f'{name}: not UTF-8 text')
    if '\x00' in s:
        raise Rejected(f'{name}: contains NUL bytes')
    return s.lstrip('\ufeff')


def read_csv(path, data, name):
    rows = list(csv.reader(io.StringIO(_text(data, name))))
    rows = [r for r in rows if any(c.strip() for c in r)]
    if not rows:
        raise Rejected(f'{name}: empty CSV')
    for r in rows[1:]:
        for c in r:
            if c[:1] in ('=', '@') or (c[:1] in ('+', '-') and len(c) > 1 and not _numeric(c)):
                return normalise_table(path, rows[0], rows[1:], name)[0], [finding(
                    'L1', 'error', 'Cell starts with a formula character', path, action='Remove spreadsheet formulas; upload values only')]
    return normalise_table(path, rows[0], rows[1:], name)


def _numeric(s):
    try:
        float(s)
        return True
    except ValueError:
        return False


def read_xlsx(data, name):
    """Each sheet named after a table dataset (e.g. "assets", "turbines") normalises exactly like its CSV."""
    try:
        import openpyxl
    except ImportError:
        raise Rejected('XLSX support is not installed in this build')
    if data[:4] != b'PK\x03\x04':
        raise Rejected(f'{name}: not an XLSX file')
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        if any(n.lower().endswith('vbaproject.bin') for n in names):
            raise Rejected(f'{name}: contains macros (vbaProject.bin); upload a macro-free .xlsx')
        if any(n.startswith('xl/externalLinks/') for n in names):
            raise Rejected(f'{name}: contains external links')
        _zip_bomb_check(z, name)
    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=False)
    if len(wb.sheetnames) > LIMITS['max_xlsx_sheets']:
        raise Rejected(f'{name}: too many sheets')
    out = []
    for sheet in wb.worksheets:
        title = sheet.title.strip()
        if title.lower() in ('instructions', 'readme', 'dictionary', 'lists'):
            continue
        path = _BY_ID.get(title)
        if not path:
            out.append({'path': None, 'source': f'{name}!{title}', 'records': [], 'findings': [finding(
                'L1', 'warning', f'Sheet "{title}" does not match any dataset and was ignored', None,
                action='Name sheets after dataset IDs, e.g. "assets"')]})
            continue
        rows = [list(r) for r in sheet.iter_rows(values_only=True)]
        rows = [r for r in rows if any(c is not None and str(c).strip() for c in r)]
        formulas = sum(1 for r in rows for c in r if isinstance(c, str) and c.startswith('='))
        if not rows:
            continue
        recs, f = normalise_table(path, rows[0], rows[1:], f'{name}!{title}')
        if formulas:
            f.insert(0, finding('L1', 'error', f'{formulas} formula cells are not evaluated', path,
                                action='Paste values (Paste Special → Values) and upload again'))
        out.append({'path': path, 'source': f'{name}!{title}', 'records': recs, 'findings': f, 'format': 'xlsx'})
    wb.close()
    return out


def read_geojson(path, data, name):
    from shapely.geometry import shape
    doc = json.loads(_text(data, name))
    if doc.get('type') == 'Feature':
        doc = {'type': 'FeatureCollection', 'features': [doc]}
    if doc.get('type') != 'FeatureCollection':
        raise Rejected(f'{name}: must be a GeoJSON FeatureCollection')
    if 'crs' in doc and 'CRS84' not in json.dumps(doc['crs']) and '4326' not in json.dumps(doc['crs']):
        raise Rejected(f'{name}: GeoJSON must be WGS84 longitude/latitude (RFC 7946)')
    findings = []
    allowed = BY_PATH.get(path, {}).get('geometry') if path else None
    for i, f in enumerate(doc.get('features', [])):
        g = f.get('geometry')
        if not g:
            findings.append(finding('L4', 'error', 'Feature has no geometry', path, i + 1, action='Add a geometry'))
            continue
        if allowed and g.get('type') not in allowed:
            findings.append(finding('L4', 'error', f'Geometry {g.get("type")} not allowed (expected {", ".join(allowed)})', path, i + 1))
        try:
            s = shape(g)
            if not s.is_valid:
                findings.append(finding('L4', 'error', 'Invalid geometry (self-intersection or bad ring)', path, i + 1,
                                        action='Repair the geometry in GIS software'))
            minx, miny, maxx, maxy = s.bounds
            if not (-180 <= minx <= maxx <= 180 and -90 <= miny <= maxy <= 90):
                findings.append(finding('L4', 'error', 'Coordinates outside WGS84 range; projected coordinates?', path, i + 1,
                                        action='Reproject to EPSG:4326 longitude/latitude'))
        except Exception as e:  # noqa: BLE001 — malformed geometry is a data finding, not a crash
            findings.append(finding('L4', 'error', f'Unreadable geometry: {e}', path, i + 1))
    if not doc.get('features'):
        findings.append(finding('L3', 'error', 'No features', path))
    return doc, findings


DISPLAY_GRID_MAX = 129


def _display_grid(src, bounds):
    """Display-only copy of an uploaded DEM: resampled (bilinear) onto a regular EPSG:4326 grid of at most 129 cells a side,
    rows north -> south, NoData kept as null. The engine never reads it; the source raster stays authoritative."""
    import numpy as np
    from rasterio.enums import Resampling
    from rasterio.transform import from_bounds
    from rasterio.warp import reproject
    west, south, east, north = bounds
    aspect = (east - west) / max(north - south, 1e-12)
    w = max(2, min(DISPLAY_GRID_MAX, src.width, round(DISPLAY_GRID_MAX * min(1.0, aspect))))
    h = max(2, min(DISPLAY_GRID_MAX, src.height, round(DISPLAY_GRID_MAX * min(1.0, 1 / aspect))))
    out = np.full((h, w), np.nan, dtype='float64')
    reproject(source=src.read(1).astype('float64'), destination=out, src_transform=src.transform, src_crs=src.crs,
              src_nodata=src.nodata, dst_transform=from_bounds(west, south, east, north, w, h), dst_crs='EPSG:4326',
              dst_nodata=np.nan, resampling=Resampling.bilinear)
    finite = out[np.isfinite(out)]
    return {'crs': 'EPSG:4326', 'west': west, 'south': south, 'east': east, 'north': north, 'width': w, 'height': h,
            'heights_m': [None if not np.isfinite(v) else round(float(v), 1) for v in out.ravel()],
            'min_m': float(finite.min()) if finite.size else None, 'max_m': float(finite.max()) if finite.size else None,
            'source_crs': src.crs.to_string(), 'source_resolution_m': [abs(src.res[0]), abs(src.res[1])],
            'source_size': [src.width, src.height], 'resampling': 'bilinear'}


def read_raster(data, name):
    import rasterio
    from rasterio.io import MemoryFile
    from rasterio.warp import transform_bounds
    try:
        with MemoryFile(data) as mem, mem.open() as src:
            if src.crs is None:
                raise Rejected(f'{name}: GeoTIFF has no CRS')
            band = src.read(1, masked=True)
            bounds = transform_bounds(src.crs, 'EPSG:4326', *src.bounds)
            valid = int(band.count())
            meta = {'crs': src.crs.to_string(), 'width': src.width, 'height': src.height,
                    'resolution_m': [abs(src.res[0]), abs(src.res[1])], 'nodata': src.nodata, 'bounds_wgs84': list(bounds),
                    'min_m': float(band.min()) if valid else None, 'max_m': float(band.max()) if valid else None,
                    'valid_fraction': valid / (src.width * src.height)}
            if valid:
                meta['display_grid'] = _display_grid(src, bounds)
    except rasterio.errors.RasterioIOError:
        raise Rejected(f'{name}: not a readable GeoTIFF')
    f = []
    if meta['valid_fraction'] < 0.95:
        f.append(finding('L4', 'warning', f'{(1 - meta["valid_fraction"]):.0%} of DEM cells are NoData', '01_watershed/dem.tif',
                         action='Check DEM coverage over the study area'))
    if meta['nodata'] is None:
        f.append(finding('L4', 'warning', 'DEM declares no NoData value', '01_watershed/dem.tif', action='Set a NoData value'))
    return meta, f


def _zip_bomb_check(z, name):
    infos = z.infolist()
    if len(infos) > LIMITS['max_zip_entries']:
        raise Rejected(f'{name}: more than {LIMITS["max_zip_entries"]} entries')
    total = sum(i.file_size for i in infos)
    if total > LIMITS['max_uncompressed_bytes']:
        raise Rejected(f'{name}: expands beyond {LIMITS["max_uncompressed_bytes"] // 2**20} MB')
    for i in infos:
        if i.compress_size and i.file_size / i.compress_size > LIMITS['max_compression_ratio'] and i.file_size > 1_000_000:
            raise Rejected(f'{name}: suspicious compression ratio in {i.filename}')


def parse_upload(filename, data):
    """→ list of parsed entries: {path, source, format, records|document|meta, findings}. Raises Rejected (L1)."""
    base = posixpath.basename(filename.replace('\\', '/'))
    ext = base.rsplit('.', 1)[-1].lower() if '.' in base else ''
    if ext not in LIMITS['allowed_extensions']:
        raise Rejected(f'{base}: file type .{ext} is not supported (allowed: {", ".join(LIMITS["allowed_extensions"])})')
    if not data:
        raise Rejected(f'{base}: empty file')
    if ext == 'zip':
        if len(data) > LIMITS['max_zip_bytes']:
            raise Rejected(f'{base}: ZIP exceeds {LIMITS["max_zip_bytes"] // 2**20} MB')
        if data[:4] != b'PK\x03\x04':
            raise Rejected(f'{base}: not a ZIP archive')
        out, hydro = [], []
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            _zip_bomb_check(z, base)
            for info in z.infolist():
                n = info.filename
                if info.is_dir() or n.startswith('__MACOSX/') or posixpath.basename(n).startswith('.'):
                    continue
                if n.startswith('/') or '..' in n.split('/') or ':' in n or '\\' in n:
                    raise Rejected(f'{base}: unsafe path {n!r} in archive')
                if (info.external_attr >> 16) & 0o170000 == 0o120000:
                    raise Rejected(f'{base}: symbolic links are not allowed ({n})')
                if n.lower().endswith('.zip'):
                    raise Rejected(f'{base}: nested archives are not allowed ({n})')
                rel = n[len(KIT_ROOT) + 1:] if n.startswith(KIT_ROOT + '/') else n
                if rel.startswith(HYDRO_EXTENSION + '/'):
                    hydro.append(rel)       # optional HydroFlow extension: recognised, never parsed or executed
                    continue
                try:
                    out.extend(parse_upload(n, z.read(info)))
                except Rejected as e:
                    out.append({'path': kit_path(n), 'source': n, 'format': 'rejected', 'records': [],
                                'findings': [finding('L1', 'error', str(e), kit_path(n), action='Fix or remove this file')]})
        if hydro:
            out.append({'path': None, 'source': HYDRO_EXTENSION + '/', 'format': 'extension', 'records': [], 'findings': [finding(
                'L1', 'info', f'Optional {HYDRO_EXTENSION}/ extension recognised ({len(hydro)} file(s)); import is not enabled in this version, '
                'so the files were not read. The project continues with the baseline turbine model.', None,
                action='See docs/specifications/project-studio/07-hydrodynamics-extension.md for the versioned schemas')]})
        return out
    if len(data) > LIMITS['max_file_bytes']:
        raise Rejected(f'{base}: exceeds {LIMITS["max_file_bytes"] // 2**20} MB')
    if ext == 'xlsx':
        return read_xlsx(data, base)
    path = kit_path(filename)
    if path is None:
        raise Rejected(f'{base}: does not match any HG-PDS dataset name')
    entry = {'path': path, 'source': filename, 'format': ext, 'records': [], 'findings': []}
    spec = BY_PATH.get(path)
    try:
        if spec and spec['format'] == 'table':
            if ext != 'csv':
                raise Rejected(f'{base}: {path} must be CSV (or a sheet in an XLSX workbook)')
            entry['records'], entry['findings'] = read_csv(path, data, base)
        elif spec and spec['format'] == 'geojson':
            entry['document'], entry['findings'] = read_geojson(path, data, base)
        elif spec and spec['format'] == 'json':
            entry['document'] = json.loads(_text(data, base))
            entry['findings'] = _json_schema_findings(path, entry['document'], spec.get('json_schema') or {})
        elif spec and spec['format'] == 'geotiff':
            if data[:4] not in (b'II*\x00', b'MM\x00*', b'II+\x00', b'MM\x00+'):
                raise Rejected(f'{base}: not a TIFF file')
            entry['meta'], entry['findings'] = read_raster(data, base)
        elif ext == 'pdf':
            if data[:5] != b'%PDF-':
                raise Rejected(f'{base}: not a PDF')
            entry['meta'] = {'kind': 'document', 'bytes': len(data)}
        elif ext in ('md', 'txt'):
            entry['meta'] = {'kind': 'document', 'bytes': len(data), 'chars': len(_text(data, base))}
        elif ext == 'png':
            if data[:8] != b'\x89PNG\r\n\x1a\n':
                raise Rejected(f'{base}: not a PNG')
            entry['meta'] = {'kind': 'image', 'width': int.from_bytes(data[16:20], 'big'), 'height': int.from_bytes(data[20:24], 'big')}
        elif ext in ('jpg', 'jpeg'):
            if data[:3] != b'\xff\xd8\xff':
                raise Rejected(f'{base}: not a JPEG')
            entry['meta'] = {'kind': 'image'}
        else:
            raise Rejected(f'{base}: .{ext} is not valid for {path}')
    except json.JSONDecodeError as e:
        raise Rejected(f'{base}: invalid JSON ({e.msg} at line {e.lineno})')
    if entry.get('meta', {}).get('kind') in ('document', 'image') and len(data) <= 20 * 1024 * 1024:
        import base64
        entry['content_b64'] = base64.b64encode(data).decode()   # for project-scoped knowledge indexing (untrusted)
    return [entry]


def _json_schema_findings(path, doc, schema):
    """Small subset of JSON Schema (required, const, enum, type, minimum/maximum, pattern, items) sufficient for the kit."""
    import re
    out = []

    def check(value, sch, where):
        if 'const' in sch and value != sch['const']:
            out.append(finding('L2', 'error', f'{where} must be {sch["const"]!r}', path, field=where))
        if 'enum' in sch and value not in sch['enum']:
            out.append(finding('L2', 'error', f'{where} must be one of {sch["enum"]}', path, field=where))
        t = sch.get('type')
        types = {'string': str, 'integer': int, 'number': (int, float), 'array': list, 'boolean': bool, 'object': dict}
        if t and not (isinstance(value, types[t]) and not (t in ('integer', 'number') and isinstance(value, bool))):
            out.append(finding('L2', 'error', f'{where} must be of type {t}', path, field=where))
            return
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            if 'minimum' in sch and value < sch['minimum']:
                out.append(finding('L2', 'error', f'{where} below minimum {sch["minimum"]}', path, field=where))
            if 'maximum' in sch and value > sch['maximum']:
                out.append(finding('L2', 'error', f'{where} above maximum {sch["maximum"]}', path, field=where))
        if isinstance(value, str) and 'pattern' in sch and not re.match(sch['pattern'], value):
            out.append(finding('L2', 'error', f'{where} does not match {sch["pattern"]}', path, field=where))
        if isinstance(value, list):
            if len(value) < sch.get('minItems', 0) or len(value) > sch.get('maxItems', 10**9):
                out.append(finding('L2', 'error', f'{where} has the wrong number of items', path, field=where))
            for i, item in enumerate(value):
                if 'items' in sch:
                    check(item, sch['items'], f'{where}[{i}]')
        if isinstance(value, dict):
            for r in sch.get('required', []):
                if r not in value or value[r] is None:
                    out.append(finding('L2', 'error', f'{where}.{r} is required', path, field=r,
                                       action=f'Add "{r}" to {path}'))
            for k, sub in sch.get('properties', {}).items():
                if k in value and value[k] is not None:
                    check(value[k], sub, k if where == '$' else f'{where}.{k}')
    check(doc, {**schema, 'type': schema.get('type', 'object')}, '$')
    return out
