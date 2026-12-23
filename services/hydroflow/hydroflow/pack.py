"""
Build the HydroFlow reference pack (data/hydroflow-reference) from worker data: precomputed OpenFOAM cases, the
surrogate model summary with a hill-chart grid, and a few optimisation studies. The API serves this pack when the
optional worker is not running, so the demo needs no CFD at run time. Values are copied, never edited.

    python3 -m hydroflow.pack <worker-data-dir> <out-dir> [--fields-cases N]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import time
from pathlib import Path

import numpy as np

from .geometry import MeshSpec, build_grid, derive, geometry_manifest, Duty
from .dataset import ENVELOPE
from .optimize import optimise
from .runner_case import ALPHA_MAX_DEG, ALPHA_MIN_DEG, SOLVER
from .surrogate import Model
from . import fieldmodel as fm

KEEP = ('case_id', 'tag', 'inputs', 'mesh_level', 'iterations', 'status', 'reason', 'performance', 'checks', 'cavitation', 'gates',
        'mesh_quality', 'wall_time_s', 'case_input_sha256', 'geometry_sha256')


def build(src: Path, out: Path, fields_cases: int = 6) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    idx = json.loads((src / 'cases/index.json').read_text())
    solved = [r for r in idx.values() if r['status'] in ('accepted', 'rejected')]
    cases = [{k: r.get(k) for k in KEEP} for r in sorted(solved, key=lambda r: (r['tag'], r['inputs']['flow_m3_s'], r['inputs']['opening']))]
    # Full fields only for the verification/manual cases and a spread of DOE cases (size budget).
    pick = [r for r in cases if r['tag'] != 'doe' and r['status'] == 'accepted']
    doe = [r for r in cases if r['tag'] == 'doe' and r['status'] == 'accepted']
    pick += doe[:: max(1, len(doe) // max(1, fields_cases - len(pick)))][: max(0, fields_cases - len(pick))]
    # Field AI (C8): latest POD model summary + its held-out test predictions; the matching CFD planes are packed too.
    field_models = []
    for f in sorted((src / 'fieldmodels').glob('pod-*.json'), key=lambda p: p.stat().st_mtime)[-1:]:
        art = json.loads(f.read_text())
        field_models.append(fm.summary(art))
        (out / 'fieldmodels').mkdir(exist_ok=True)
        (out / 'fieldmodels' / f"{art['model_id']}.test.json").write_text(json.dumps(
            {'model_id': art['model_id'], 'spans': art['spans'], 'cases': art['test_predictions']}))
        have = {r['case_id'] for r in pick}
        pick += [r for r in doe if r['case_id'] in art['test_case_ids'] and r['case_id'] not in have]
    for r in pick:
        d = out / 'cases' / r['case_id']
        d.mkdir(parents=True, exist_ok=True)
        for name in ('result.json', 'fields.json'):
            shutil.copyfile(src / 'cases' / r['case_id'] / 'hydroflow' / name, d / name)
    models, studies = [], []
    for f in sorted((src / 'models').glob('gpr-*.json'), key=lambda p: p.stat().st_mtime)[-1:]:
        art = json.loads(f.read_text())
        m = Model(art)
        q = np.linspace(*ENVELOPE['flow_m3_s'], 31)
        o = np.linspace(*ENVELOPE['opening'], 29)
        grid = m.evaluate(np.array([[a, b] for a in q for b in o]))
        (out / 'models').mkdir(exist_ok=True)
        (out / 'models' / f"{art['model_id']}.hill.json").write_text(json.dumps(
            {'model_id': art['model_id'], 'flow_m3_s': q.round(4).tolist(), 'opening': o.round(4).tolist(), 'grid': grid}))
        models.append({k: art[k] for k in ('model_id', 'kind', 'geometry_id', 'geometry_sha256', 'features', 'fixed_speed_rpm', 'metrics',
                                           'deployable', 'targets_declared', 'ood', 'split_sha256', 'trained_at')} | {'n_train': len(art['train_case_ids'])})
        for head in (45.0, 50.0, 55.0):
            for objective in ('max_efficiency', 'max_power'):
                res = optimise(m, head, objective)
                studies.append({'study_id': 's-' + hashlib.sha256(f'{art["model_id"]}{head}{objective}'.encode()).hexdigest()[:12],
                                'kind': 'optimise', 'model_id': art['model_id'], 'request': {'head_m': head, 'objective': objective},
                                'result': res, 'verification': None, 'note': 'precomputed with the shipped surrogate; not CFD verified unless stated'})
    rp = derive()
    grid = build_grid(rp, MeshSpec.level(0))
    caps = {'solver': SOLVER, 'threads': 4, 'concurrency': 1, 'envelope': ENVELOPE,
            'guide_vane_calibration': {'alpha_min_deg': ALPHA_MIN_DEG, 'alpha_max_deg': ALPHA_MAX_DEG, 'kind': 'synthetic linear'},
            'mesh_levels': {lv: MeshSpec.level(lv).cells for lv in (0, 1, 2)}, 'objectives': ['max_power', 'max_efficiency', 'min_water_for_power', 'balanced'],
            'geometry': geometry_manifest(rp, grid), 'duty': {'speed_rpm': Duty().speed_rpm, 'poles': Duty().poles, 'frequency_hz': Duty().frequency_hz},
            'gates': {'torque_stability_last200': 0.005, 'head_stability_last200': 0.005, 'mass_imbalance': 0.001, 'euler_torque_gap': 0.03}}
    for extra in ('dataset.json', 'benchmarks.json', 'mesh_study.json'):
        if (src / extra).exists():
            shutil.copyfile(src / extra, out / extra)
    index = {'generated_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'provenance': 'reference_pack (OpenFOAM v2506 results computed by the HydroFlow worker)',
             'capabilities': caps, 'cases': cases, 'models': models, 'field_models': field_models, 'studies': studies,
             'fields_available_for': [r['case_id'] for r in pick]}
    (out / 'index.json').write_text(json.dumps(index, indent=1))
    return index


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('src'); ap.add_argument('out'); ap.add_argument('--fields-cases', type=int, default=6)
    a = ap.parse_args()
    i = build(Path(a.src), Path(a.out), a.fields_cases)
    print(json.dumps({'cases': len(i['cases']), 'models': len(i['models']), 'studies': len(i['studies']), 'fields': i['fields_available_for']}, indent=1))
