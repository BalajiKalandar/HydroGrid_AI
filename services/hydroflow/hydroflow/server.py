"""
HydroFlow worker API (internal; the HydroGrid API is the only client and owns user authorisation and persistence).
One CFD job at a time (owner budget: 4 threads, 6 GB). Content-addressed case ids; failed cases are quarantined.
"""
from __future__ import annotations

import json
import os
import threading
import time
import traceback
from pathlib import Path
from typing import Literal

import numpy as np
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from . import execute as ex
from . import fieldmodel as fm
from .dataset import ENVELOPE, _why, case_id, design, group_split
from .geometry import Duty, MeshSpec, build_grid, derive, geometry_manifest
from .optimize import OBJECTIVES, allocate, optimise
from .pipeline import solve_runner
from .runner_case import ALPHA_MAX_DEG, ALPHA_MIN_DEG, SOLVER, OperatingPoint
from .surrogate import Model, train

DATA = Path(os.environ.get('HYDROFLOW_DATA', '/data'))
CASES = DATA / 'cases'
MODELS = DATA / 'models'
STUDIES = DATA / 'studies'
THREADS = int(os.environ.get('HYDROFLOW_THREADS', '4'))
for d in (CASES, MODELS, STUDIES):
    d.mkdir(parents=True, exist_ok=True)

app = FastAPI(title='HydroFlow worker', version='1.0.0')
lock = threading.RLock()
queue: list[str] = []
current: dict = {}


def _index() -> dict:
    f = CASES / 'index.json'
    return json.loads(f.read_text()) if f.exists() else {}


def _save(index: dict) -> None:
    tmp = CASES / 'index.json.tmp'
    tmp.write_text(json.dumps(index, indent=1))
    tmp.replace(CASES / 'index.json')


def _update(cid: str, **kw) -> dict:
    with lock:
        idx = _index()
        idx[cid] = {**idx.get(cid, {}), **kw}
        _save(idx)
        return idx[cid]


def _worker() -> None:
    while True:
        with lock:
            cid = queue.pop(0) if queue else None
        if not cid:
            time.sleep(1)
            continue
        rec = _index()[cid]
        if rec.get('status') == 'cancelled':
            continue
        current.clear(); current.update(case_id=cid)
        _update(cid, status='running', started=time.time(), stage='geometry_mesh')
        try:
            op = OperatingPoint(rec['inputs']['flow_m3_s'], rec['inputs']['opening'], rec['mesh_level'], rec['iterations'])
            r = solve_runner(CASES / cid, op, THREADS, lambda s, i: _update(cid, stage=s, iteration=i.get('iteration')))
            acc = r['convergence']['accepted']
            _update(cid, status='accepted' if acc else 'rejected', reason=None if acc else _why(r), finished=time.time(),
                    performance=r['performance'], checks=r['checks'], cavitation=r['cavitation_screening'],
                    gates=r['convergence']['gates'], mesh_quality=r['mesh_quality'], wall_time_s=r['wall_time_s'],
                    case_input_sha256=r['case_input_sha256'], geometry_sha256=r['geometry_sha256'], stage='done')
        except ex.Cancelled:
            _update(cid, status='cancelled', finished=time.time(), stage='cancelled')
        except Exception as e:
            _update(cid, status='failed', reason=f'{e}'[-1500:], finished=time.time(), stage='failed',
                    trace=traceback.format_exc()[-1500:])
        finally:
            current.clear()


threading.Thread(target=_worker, daemon=True).start()
# A restart leaves no running process: mark interrupted cases failed (never silently accepted).
with lock:
    _i = _index()
    for _c, _r in _i.items():
        if _r.get('status') in ('running', 'queued'):
            _r.update(status='failed', reason='worker restarted before completion')
    _save(_i)


class CaseIn(BaseModel):
    flow_m3_s: float = Field(ge=ENVELOPE['flow_m3_s'][0], le=ENVELOPE['flow_m3_s'][1])
    opening: float = Field(ge=ENVELOPE['opening'][0], le=ENVELOPE['opening'][1])
    mesh_level: int = Field(0, ge=0, le=2)
    iterations: int = Field(1500, ge=600, le=4000)
    tag: Literal['manual', 'doe', 'verification', 'mesh_study'] = 'manual'
    study_id: str | None = Field(None, pattern=r'^s-[0-9a-f]{12}$')


def enqueue(c: CaseIn) -> dict:
    inputs = {'flow_m3_s': round(c.flow_m3_s, 4), 'opening': round(c.opening, 4)}
    cid = case_id(inputs, c.mesh_level, c.iterations)
    with lock:
        idx = _index()
        if cid in idx and idx[cid]['status'] in ('queued', 'running', 'accepted', 'rejected'):
            rec = idx[cid]
            if c.study_id:
                rec.setdefault('studies', [])
                if c.study_id not in rec['studies']:
                    rec['studies'].append(c.study_id)
                _save(idx)
            return {**rec, 'deduplicated': True}
        rec = {'case_id': cid, 'tag': c.tag, 'inputs': inputs, 'mesh_level': c.mesh_level, 'iterations': c.iterations,
               'status': 'queued', 'stage': 'queued', 'created': time.time(), 'studies': [c.study_id] if c.study_id else []}
        idx[cid] = rec
        _save(idx)
        queue.append(cid)
        return rec


@app.get('/health')
def health():
    return {'ok': True, 'queue': len(queue), 'running': current.get('case_id'), 'threads': THREADS}


@app.get('/capabilities')
def capabilities():
    rp = derive()
    grid = build_grid(rp, MeshSpec.level(0))
    return {'solver': SOLVER, 'threads': THREADS, 'concurrency': 1, 'envelope': ENVELOPE,
            'guide_vane_calibration': {'alpha_min_deg': ALPHA_MIN_DEG, 'alpha_max_deg': ALPHA_MAX_DEG, 'kind': 'synthetic linear'},
            'mesh_levels': {lv: MeshSpec.level(lv).cells for lv in (0, 1, 2)}, 'objectives': OBJECTIVES,
            'geometry': geometry_manifest(rp, grid), 'duty': {'speed_rpm': Duty().speed_rpm, 'poles': Duty().poles, 'frequency_hz': Duty().frequency_hz},
            'gates': {'torque_stability_last200': 0.005, 'head_stability_last200': 0.005, 'mass_imbalance': 0.001, 'euler_torque_gap': 0.03}}


@app.post('/cases', status_code=202)
def post_case(c: CaseIn):
    return enqueue(c)


@app.get('/cases')
def list_cases(tag: str | None = None):
    idx = _index()
    return [{k: v for k, v in r.items() if k != 'trace'} for r in idx.values() if not tag or r.get('tag') == tag]


@app.get('/cases/{cid}')
def get_case(cid: str):
    r = _index().get(cid)
    if not r:
        raise HTTPException(404, 'case not found')
    if r['status'] == 'running':
        r['iteration'] = ex.last_iteration(CASES / cid)
    return r


def _artifact(cid: str, name: str):
    r = _index().get(cid)
    if not r:
        raise HTTPException(404, 'case not found')
    if r['status'] not in ('accepted', 'rejected'):
        raise HTTPException(409, f"case is {r['status']}; no results")
    f = CASES / cid / 'hydroflow' / name
    if not f.exists():
        raise HTTPException(404, 'artifact missing')
    return json.loads(f.read_text())


@app.get('/cases/{cid}/result')
def case_result(cid: str):
    return _artifact(cid, 'result.json')


@app.get('/cases/{cid}/fields')
def case_fields(cid: str):
    return _artifact(cid, 'fields.json')


@app.post('/cases/{cid}/cancel')
def cancel(cid: str):
    with lock:
        idx = _index()
        r = idx.get(cid)
        if not r:
            raise HTTPException(404, 'case not found')
        if r['status'] == 'queued':
            if cid in queue:
                queue.remove(cid)
            r.update(status='cancelled', finished=time.time(), stage='cancelled')
            _save(idx)
        elif r['status'] == 'running':
            (CASES / cid).mkdir(parents=True, exist_ok=True)
            (CASES / cid / 'CANCEL').touch()
            r['cancellation_requested'] = True
            _save(idx)
        else:
            raise HTTPException(409, f"case is {r['status']}")
        return r


class GenerateIn(BaseModel):
    n: int = Field(8, ge=1, le=96)
    skip: int = Field(0, ge=0, le=512)


@app.post('/datasets/generate', status_code=202)
def generate(g: GenerateIn):
    pts = design(g.skip + g.n)[g.skip:]
    return [enqueue(CaseIn(flow_m3_s=p['flow_m3_s'], opening=p['opening'], tag='doe')) for p in pts]


@app.get('/datasets/doe')
def dataset():
    recs = list(_index().values())
    doe = [r for r in recs if r.get('tag') == 'doe']
    try:
        split = group_split(recs)
    except ValueError as e:
        split = {'error': str(e)}
    return {'cases': len(doe), 'by_status': {s: sum(r['status'] == s for r in doe) for s in {r['status'] for r in doe}},
            'split': split, 'design': {'method': 'scrambled Sobol (scipy.stats.qmc)', 'seed': 20261223, 'envelope': ENVELOPE}}


@app.post('/models/train')
def train_model():
    recs = list(_index().values())
    try:
        split = group_split(recs)
    except ValueError as e:
        raise HTTPException(409, str(e))
    art = train(recs, split)
    (MODELS / f"{art['model_id']}.json").write_text(json.dumps({**art, 'split': split}))
    return _model_summary(art)


def _model_summary(art: dict) -> dict:
    return {k: art[k] for k in ('model_id', 'kind', 'geometry_id', 'geometry_sha256', 'features', 'fixed_speed_rpm', 'metrics',
                                'deployable', 'targets_declared', 'ood', 'split_sha256', 'trained_at')} | {'n_train': len(art['train_case_ids'])}


def _model(mid: str) -> Model:
    f = MODELS / f'{mid}.json'
    if not f.exists() or not mid.startswith('gpr-'):
        raise HTTPException(404, 'model not found')
    return Model(json.loads(f.read_text()))


@app.get('/models')
def models():
    return [_model_summary(json.loads(f.read_text())) for f in sorted(MODELS.glob('gpr-*.json'))]


@app.get('/models/{mid}')
def model(mid: str):
    return _model_summary(_model(mid).art)


class PredictIn(BaseModel):
    points: list[tuple[float, float]] = Field(min_length=1, max_length=2000)


@app.post('/models/{mid}/predict')
def predict(mid: str, p: PredictIn):
    return _model(mid).evaluate(np.array(p.points, float))


FIELD_MODELS = DATA / 'fieldmodels'
FIELD_MODELS.mkdir(parents=True, exist_ok=True)


@app.post('/fieldmodels/train')
def train_field_model():
    recs = [r for r in _index().values() if r.get('mesh_level', 0) == 0]
    try:
        split = group_split(recs)
        art = fm.train_fields(recs, split, CASES)
    except ValueError as e:
        raise HTTPException(409, str(e))
    (FIELD_MODELS / f"{art['model_id']}.json").write_text(json.dumps(art))
    return fm.summary(art)


@app.get('/fieldmodels')
def field_models():
    return [fm.summary(json.loads(f.read_text())) for f in sorted(FIELD_MODELS.glob('pod-*.json'))]


def _field_model(mid: str) -> fm.FieldModel:
    f = FIELD_MODELS / f'{mid}.json'
    if not mid.startswith('pod-') or not f.exists():
        raise HTTPException(404, 'field model not found')
    return fm.FieldModel(json.loads(f.read_text()))


@app.get('/fieldmodels/{mid}/test')
def field_test(mid: str):
    """Held-out test-region predictions stored at training time, for side-by-side comparison with the CFD planes."""
    a = _field_model(mid).art
    return {'model_id': mid, 'provenance': 'AI field estimate (POD+GPR) at held-out test cases; not CFD', 'spans': a['spans'],
            'cases': a['test_predictions']}


class FieldPredictIn(BaseModel):
    flow_m3_s: float
    opening: float


@app.post('/fieldmodels/{mid}/predict')
def field_predict(mid: str, p: FieldPredictIn):
    m = _field_model(mid)
    if not m.art['deployable']:
        raise HTTPException(409, 'field model missed its predeclared target; predictions are refused')
    (qlo, qhi), (olo, ohi) = ENVELOPE['flow_m3_s'], ENVELOPE['opening']
    d = m.distance(p.flow_m3_s, p.opening)
    if not (qlo <= p.flow_m3_s <= qhi and olo <= p.opening <= ohi) or d > m.art['ood']['max_support_distance']:
        raise HTTPException(422, f'out of distribution (support distance {d:.2f} > {m.art["ood"]["max_support_distance"]:.2f} or outside envelope)')
    P = m.predict(p.flow_m3_s, p.opening)
    return {'model_id': mid, 'provenance': 'AI field estimate (POD+GPR); not CFD', 'inputs': p.model_dump(),
            'metrics': m.art['metrics'],
            'planes': [{**c, 'p_pa': P[i].round(1).tolist()} for i, c in enumerate(m.art['coords'])]}


class OptimiseIn(BaseModel):
    model_id: str
    head_m: float = Field(ge=20, le=90)
    objective: Literal['max_power', 'max_efficiency', 'min_water_for_power', 'balanced']
    power_target_w: float | None = Field(None, gt=0, le=1e8)
    weights: tuple[float, float] = (0.5, 0.5)


def _study_id(body: dict) -> str:
    import hashlib
    return 's-' + hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()[:12]


@app.post('/studies/optimise')
def study_optimise(o: OptimiseIn):
    m = _model(o.model_id)
    if not m.art.get('deployable'):
        note = 'model did not meet its predeclared test targets: candidate is exploratory only'
    else:
        note = None
    res = optimise(m, o.head_m, o.objective, o.power_target_w, o.weights)
    body = {'kind': 'optimise', 'request': o.model_dump(), 'model_id': o.model_id}
    sid = _study_id(body)
    study = {'study_id': sid, **body, 'result': res, 'model_note': note, 'created': time.time(), 'verification': None}
    (STUDIES / f'{sid}.json').write_text(json.dumps(study))
    return study


class AllocateIn(BaseModel):
    model_id: str
    gross_head_m: float = Field(ge=20, le=90)
    units_available: int = Field(2, ge=1, le=4)
    objective: Literal['max_power', 'min_water_for_power']
    total_flow_m3_s: float | None = Field(None, gt=0, le=60)
    power_target_w: float | None = Field(None, gt=0, le=1e8)


@app.post('/studies/allocate')
def study_allocate(a: AllocateIn):
    res = allocate(_model(a.model_id), a.gross_head_m, a.units_available, a.objective, a.total_flow_m3_s, a.power_target_w)
    body = {'kind': 'allocate', 'request': a.model_dump(), 'model_id': a.model_id}
    sid = _study_id(body)
    study = {'study_id': sid, **body, 'result': res, 'created': time.time()}
    (STUDIES / f'{sid}.json').write_text(json.dumps(study))
    return study


@app.get('/studies/{sid}')
def get_study(sid: str):
    f = STUDIES / f'{sid}.json'
    if not f.exists():
        raise HTTPException(404, 'study not found')
    s = json.loads(f.read_text())
    v = s.get('verification')
    if v and v.get('case_id'):
        r = _index().get(v['case_id'], {})
        v['status'] = r.get('status')
        if r.get('status') == 'accepted':
            c = s['result']['candidate']
            perf = r['performance']
            v['solved'] = {'runner_head_m': perf['runner_head_m'], 'shaft_power_w': perf['shaft_power_w'], 'runner_efficiency': perf['runner_hydraulic_efficiency']}
            v['predicted'] = {'runner_head_m': c['runner_head_m'], 'shaft_power_w': c['shaft_power_w'], 'runner_efficiency': c['runner_efficiency']}
            v['error'] = {'efficiency_pp': (c['runner_efficiency'] - perf['runner_hydraulic_efficiency']) * 100,
                          'power_rel': (c['shaft_power_w'] - perf['shaft_power_w']) / perf['shaft_power_w'],
                          'head_m': c['runner_head_m'] - perf['runner_head_m']}
            v['within_prediction_interval_90'] = bool(abs(c['runner_efficiency'] - perf['runner_hydraulic_efficiency']) <= 1.645 * c['runner_efficiency_sd'])
            v['verdict'] = 'independently CFD checked' if v['within_prediction_interval_90'] else 'CFD check disagrees with the prediction: candidate rejected'
        elif r.get('status') in ('rejected', 'failed', 'cancelled'):
            v['verdict'] = f"verification case {r.get('status')}: candidate unverified"
    return s


@app.post('/studies/{sid}/verify', status_code=202)
def verify(sid: str):
    f = STUDIES / f'{sid}.json'
    if not f.exists():
        raise HTTPException(404, 'study not found')
    s = json.loads(f.read_text())
    c = (s.get('result') or {}).get('candidate')
    if s['kind'] != 'optimise' or not c:
        raise HTTPException(409, 'study has no single-unit candidate to verify')
    rec = enqueue(CaseIn(flow_m3_s=min(max(c['flow_m3_s'], 6), 15), opening=min(max(c['opening'], 0.3), 1.0), tag='verification', study_id=sid))
    s['verification'] = {'case_id': rec['case_id'], 'requested': time.time()}
    f.write_text(json.dumps(s))
    return s['verification']


@app.get('/verification')
def verification():
    out = {}
    for f in sorted((DATA / 'verification').glob('*.json')) if (DATA / 'verification').exists() else []:
        out[f.stem] = json.loads(f.read_text())
    return out
