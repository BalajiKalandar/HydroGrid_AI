"""HydroFlow unit tests that need no OpenFOAM (geometry, mesh topology, design of experiments, surrogate, optimiser).
Run inside the worker image:  python3 -m pytest -q /opt/hydroflow/app/../tests  (or with the source bind-mounted)."""
import json
import math

import numpy as np
import pytest

from hydroflow.dataset import ENVELOPE, case_id, design, group_split
from hydroflow.geometry import Duty, MeshSpec, build_grid, derive, geometry_manifest
from hydroflow.optimize import allocate, head_line, optimise
from hydroflow.polymesh import write_structured
from hydroflow.surrogate import Model, train


def test_duty_speed_from_poles():
    d = Duty()
    assert d.speed_rpm == pytest.approx(375.0)
    assert d.omega == pytest.approx(375.0 * 2 * math.pi / 60)


def test_sizing_is_deterministic_and_in_francis_range():
    a, b = derive(), derive()
    assert a.manifest() == b.manifest()
    m = a.manifest()
    assert 60 < m['specific_speed_ns'] < 400           # Francis range (metric n_s)
    assert m['blades'] == 13


def test_grid_volumes_positive_and_manifest_hash_stable():
    rp = derive()
    g = build_grid(rp, MeshSpec.level(0))
    p = g.points
    # hexahedron volume sign from the (i, j, k) triple product at every cell corner 000
    a = p[1:, :-1, :-1] - p[:-1, :-1, :-1]
    b = p[:-1, 1:, :-1] - p[:-1, :-1, :-1]
    c = p[:-1, :-1, 1:] - p[:-1, :-1, :-1]
    vol = np.einsum('...i,...i', np.cross(a, b), c)
    assert (np.sign(vol) == np.sign(vol.flat[0])).all()
    m1, m2 = geometry_manifest(rp, g), geometry_manifest(rp, build_grid(rp, MeshSpec.level(0)))
    assert m1['geometry_sha256'] == m2['geometry_sha256']
    assert 'blade thickness' in m1['not_included']


def test_polymesh_counts_and_missing_patch(tmp_path):
    n = 3
    x, y, z = np.meshgrid(np.arange(n + 1.0), np.arange(n + 1.0), np.arange(n + 1.0), indexing='ij')
    pts = np.stack([x, y, z], -1)
    sides = ('i0', 'i1', 'j0', 'j1', 'k0', 'k1')
    write_structured(tmp_path, pts, [{'name': s, 'type': 'patch', 'side': s} for s in sides])
    owner = (tmp_path / 'constant/polyMesh/owner').read_text()
    faces = 3 * n * n * (n - 1) + 6 * n * n            # internal + boundary faces of an n^3 block
    assert f'\n{faces}\n(' in owner
    with pytest.raises(Exception):
        write_structured(tmp_path / 'bad', pts, [{'name': s, 'type': 'patch', 'side': s} for s in sides[:-1]])


def test_design_is_deterministic_and_inside_envelope():
    a, b = design(16), design(16)
    assert a == b
    for p in a:
        assert ENVELOPE['flow_m3_s'][0] <= p['flow_m3_s'] <= ENVELOPE['flow_m3_s'][1]
        assert ENVELOPE['opening'][0] <= p['opening'] <= ENVELOPE['opening'][1]
    assert case_id(a[0], 0, 1500) == case_id(dict(a[0]), 0, 1500)
    assert case_id(a[0], 0, 1500) != case_id(a[0], 1, 1500)


# ------------------------------------------------------------------ surrogate on an analytic test function
# (unit test of the code path only; not engineering data)

def _records(n=24):
    recs = []
    for i, p in enumerate(design(n)):
        q, o = p['flow_m3_s'], p['opening']
        H = 40 + 2.0 * q - 8 * (o - 0.6) ** 2 * 10
        eta = 0.93 - 0.002 * (q - 12) ** 2 - 0.3 * (o - 0.6) ** 2
        T = eta * 998.2 * 9.81 * q * H / Duty().omega
        recs.append({'case_id': f'r-{i:012x}', 'tag': 'doe', 'status': 'accepted', 'inputs': p, 'geometry_sha256': 'x' * 64,
                     'performance': {'runner_head_m': H, 'torque_n_m': T, 'shaft_power_w': T * Duty().omega, 'runner_hydraulic_efficiency': eta},
                     'cavitation': {'margin_pa': 40000 - 1500 * (q - 6)}})
    return recs


def test_group_split_is_disjoint_and_hashed():
    s = group_split(_records())
    ids = s['train'] + s['validation'] + s['test']
    assert len(ids) == len(set(ids)) == 24
    assert s['test'] and s['validation'] and len(s['sha256']) == 64


@pytest.fixture(scope='module')
def model():
    recs = _records()
    art = train(recs, group_split(recs))
    return Model(json.loads(json.dumps(art)))   # round-trip through JSON like the worker


def test_surrogate_metrics_and_ood(model):
    assert model.art['model_id'].startswith('gpr-')
    assert set(model.art['metrics']['test']) >= {'efficiency_mae_pp', 'power_mean_rel_error', 'interval_90_coverage'}
    inside, outside = model.evaluate(np.array([[12.0, 0.6], [20.0, 0.6]]))
    assert not inside['out_of_distribution'] and outside['out_of_distribution']
    assert inside['runner_efficiency_sd'] > 0


def test_optimiser_respects_constraints_and_reports_baseline(model):
    line = head_line(model, 60.0)
    assert all(not e['out_of_distribution'] for e in line if e['feasible'])
    r = optimise(model, 60.0, 'max_efficiency')
    if r['candidate']:
        c = r['candidate']
        assert c['feasible'] and c['electrical_power_w'] <= 6e6 + 1
        assert 'constant-efficiency' in r['baseline_definition']
    with pytest.raises(ValueError):
        optimise(model, 60.0, 'min_water_for_power')        # needs a power target


def test_allocation_shares_penstock_loss(model):
    r = allocate(model, 62.0, 2, 'max_power', total_flow_m3_s=30.0)
    if r.get('best'):
        b = r['best']
        assert b['total_flow_m3_s'] <= 30.0 + 1e-9
        assert b['net_head_m'] == pytest.approx(62.0 - 2.0 * (b['total_flow_m3_s'] / 30.0) ** 2)


def test_field_model_pod_learns_smooth_field_and_round_trips(tmp_path):
    """POD+GPR on an analytic pressure field: low test error, beats the mean field, JSON artifact reproduces it."""
    from hydroflow import fieldmodel as fm
    recs = _records()
    xi, yj = np.meshgrid(np.linspace(0, 1, 20), np.linspace(0, 1, 6), indexing='ij')
    for r in recs:
        q, o = r['inputs']['flow_m3_s'], r['inputs']['opening']
        planes = []
        for s in fm.SPANS:
            p = 1e5 * (1 - xi) * (0.5 + 0.05 * q) + 3e4 * o * np.sin(np.pi * yj) * (1 + s) + 1e4 * xi * yj * q * o
            planes.append({'span': s, 'm': xi.tolist(), 'rtheta': yj.tolist(), 'r': (xi + 1).tolist(), 'p_pa': p.tolist()})
        d = tmp_path / r['case_id'] / 'hydroflow'
        d.mkdir(parents=True)
        (d / 'fields.json').write_text(json.dumps({'planes': planes}))
    art = fm.train_fields(recs, group_split(recs), tmp_path)
    m = art['metrics']
    assert art['model_id'].startswith('pod-')
    assert m['test_nrmse_mean'] < m['baseline_mean_field_nrmse']
    assert m['test_nrmse_mean'] < 0.05 and art['deployable']
    assert m['artifact_consistency_max_abs_pa'] < 1e-3
    loaded = fm.FieldModel(json.loads(json.dumps(art)))
    assert loaded.predict(10.0, 0.6).shape == (3, 20, 6)
    assert loaded.distance(30.0, 0.6) > art['ood']['max_support_distance']
