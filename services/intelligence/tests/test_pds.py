"""Project Studio (HG-PDS v1.0): parser, six validation layers, kit compiler and bundle scope.

Kits go through the same path as the API: kit → ZIP → parse_upload → stored datasets → compile_kit.
"""
import copy

import pytest

from app.pds import kits
from app.pds.bundle import compile_kit, export_hg001
from app.pds.catalogue import DATASETS, catalogue
from app.pds.parse import Rejected, parse_upload


def _stored(entries):
    """What the API stores per path (projects.ts ingestFile): document, else records, else meta."""
    out = {}
    for e in entries:
        if not e.get('path') or e.get('format') == 'rejected':
            continue
        if 'document' in e:
            out[e['path']] = {'document': e['document']}
        elif e.get('meta') is None:
            out[e['path']] = {'records': e.get('records', [])}
        else:
            out[e['path']] = {'meta': e['meta']}
    return out


def _parse_kit(kit):
    entries = parse_upload('kit.zip', kits.to_zip(kits.kit_files(kit)))
    return entries, _stored(entries)


def _approve_all(datasets, code):
    first = compile_kit(datasets, code, {}, 'draft')
    return {a['parameter']: a['suggested_value'] for a in first['required_assumptions']}, first


def _errors(findings, layer):
    return [f for f in findings if f['layer'] == layer and f['severity'] == 'error']


@pytest.fixture(scope='module')
def hg001_kit():
    return export_hg001()


@pytest.fixture(scope='module')
def hg003_kit():
    return kits.hg003_kit()


def test_catalogue_counts_and_requirement_codes():
    cat = catalogue()
    assert len(cat['datasets']) == len(DATASETS) == 58
    assert {d['requirement'] for d in cat['datasets']} <= {'R', 'C', 'O'}
    assert set(cat['validation_layers']) == {'L1', 'L2', 'L3', 'L4', 'L5', 'L6'}


def test_hg001_round_trip_compiles_ready(hg001_kit):
    entries, datasets = _parse_kit(hg001_kit)
    assert not [f for e in entries for f in e['findings'] if f['severity'] == 'error']
    approvals, _ = _approve_all(datasets, 'HG-002')
    out = compile_kit(datasets, 'HG-002', approvals, 'v1')
    assert out['ready'], [f for f in out['findings'] if f['severity'] == 'error'][:5]
    assert out['required_assumptions'] == []
    assert out['bundle']['__bundle_sha256__']


def test_missing_inputs_are_never_filled_silently(hg001_kit):
    _, datasets = _parse_kit(hg001_kit)
    out = compile_kit(datasets, 'HG-002', {}, 'draft')
    assert not out['ready']
    assert out['required_assumptions'], 'unapproved inputs must be listed, not defaulted'
    assert _errors(out['findings'], 'L6')


def test_hg003_targets_and_warnings(hg003_kit):
    _, datasets = _parse_kit(hg003_kit)
    approvals, first = _approve_all(datasets, 'HG-003')
    assert 20 <= len(first['required_assumptions']) <= 40
    out = compile_kit(datasets, 'HG-003', approvals, 'v1')
    assert out['ready']
    s = out['summary']
    text = repr(s)
    assert '30000' in text.replace(',', '').replace('_', '') or s.get('population') == 30000, s
    # The return pump is undersized for its nominal head: reported, not hidden.
    assert any(f['layer'] == 'L5' and f['severity'] == 'warning' for f in out['findings'])


def test_version_label_changes_asset_identities(hg003_kit):
    _, datasets = _parse_kit(hg003_kit)
    approvals, _ = _approve_all(datasets, 'HG-003')
    v1 = compile_kit(datasets, 'HG-003', approvals, 'v1')['bundle']['registry.json']
    v2 = compile_kit(datasets, 'HG-003', approvals, 'v2')['bundle']['registry.json']
    ids1, ids2 = {a['asset_id'] for a in v1['assets']}, {a['asset_id'] for a in v2['assets']}
    assert ids1.isdisjoint(ids2)
    assert {a['asset_code'] for a in v1['assets']} == {a['asset_code'] for a in v2['assets']}
    assert v1['source_ids'] == v2['source_ids'] and v1['source_ids']


@pytest.mark.parametrize('name,layer', [
    ('L2_efficiency_above_one', 'L2'),
    ('L2_missing_required_dataset', 'L2'),
    ('L3_duplicate_asset_id', 'L3'),
    ('L4_swapped_coordinates', 'L4'),
    ('L5_turbine_rating_infeasible', 'L5'),
    ('L6_five_turbines_unsupported', 'L6'),
])
def test_invalid_kits_fail_their_layer(name, layer):
    fixtures, _ = kits.invalid_fixtures()
    entries, datasets = _parse_kit(copy.deepcopy(fixtures[name]))
    findings = [f for e in entries for f in e['findings']]
    if layer in ('L4', 'L5', 'L6', 'L2'):
        approvals = {}
        try:
            approvals, _ = _approve_all(datasets, 'TS-001')
        except Exception:
            pass
        findings += compile_kit(datasets, 'TS-001', approvals, 'draft')['findings']
    assert _errors(findings, layer), f'{name}: no {layer} error in {[(f["layer"], f["severity"], f["message"][:60]) for f in findings][:8]}'


@pytest.mark.parametrize('name', ['L1_traversal.zip', 'L1_macro.xlsx', 'L1_formula.zip', 'L1_not_utf8.zip', 'L1_bomb.zip', 'L1_executable.exe'])
def test_unsafe_files_are_rejected(name):
    _, raw = kits.invalid_fixtures()
    try:
        entries = parse_upload(name, raw[name])
    except Rejected:
        return
    errors = _errors([f for e in entries for f in e['findings']], 'L1')
    assert errors, f'{name} was accepted'
    if name in ('L1_formula.zip', 'L1_not_utf8.zip'):  # rejected for its content, not its name
        assert any('formula' in f['message'] or 'UTF-8' in f['message'] for f in errors), errors


@pytest.mark.parametrize('kind', ['blank', 'xlsx', 'hg003', 'dictionary', 'invalid'])
def test_packages_build(kind):
    data = kits.package(kind)
    body = data[0] if isinstance(data, tuple) else data
    assert len(body) > 100


def test_bundle_scope_runs_project_engine(hg003_kit):
    from app.config import bundle_scope
    from app.registry import registry
    _, datasets = _parse_kit(hg003_kit)
    approvals, _ = _approve_all(datasets, 'HG-003')
    bundle = compile_kit(datasets, 'HG-003', approvals, 'v1')['bundle']
    builtin_codes = {a['asset_id'] for a in registry()[0]}
    with bundle_scope(bundle):
        scoped = {a['asset_id'] for a in registry()[0]}
    assert scoped and scoped.isdisjoint(builtin_codes)
    assert {a['asset_id'] for a in registry()[0]} == builtin_codes, 'scope must not leak after exit'


def test_four_unit_layout_compiles_and_conserves(hg003_kit):
    """T2: 1-4 turbines and 1-4 return pumps. Three/four-unit plants dispatch every unit and keep both balances closed."""
    from app.config import bundle_scope
    from app.simulation.engine import run_simulation
    _, datasets = _parse_kit(kits.with_units(hg003_kit, 4, 3))
    approvals, _ = _approve_all(datasets, 'HG-003')
    out = compile_kit(datasets, 'HG-003', approvals, 'v1')
    assert out['ready'] and not _errors(out['findings'], 'L6')
    assert not [f for f in out['findings'] if 'no connections' in f['message']]
    assert out['summary']['turbines'] == 4 and out['summary']['return_pumps'] == 3
    req = {'schema_version': '1.0.0', 'scenario_id': 'SCN-001', 'start_utc': '2025-06-01T00:00:00Z', 'duration_hours': 24, 'dispatch_mode': 'hybrid'}
    with bundle_scope(out['bundle']):
        run = run_simulation(req)
    assert {len(s['hydro_unit_power_w']) for s in run['steps']} == {4}
    assert {len(s['pump_unit_power_w']) for s in run['steps']} == {3}
    assert max(max(s['hydro_unit_power_w'][2:]) for s in run['steps']) > 0, 'units 3-4 must dispatch'
    assert run['validation']['passed']
