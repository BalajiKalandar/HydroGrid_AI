"""
C4 dataset: design of experiments over the feasible envelope, sequential CFD batch, accepted/rejected bookkeeping,
immutable group splits by operating region (no leakage between neighbouring cases).

Independent controls: whole-unit discharge Q [m3/s] and guide-vane opening [-]; head is solved; speed fixed.
Envelope from the registry: Q in [6, 15] m3/s per unit (min/max flow), opening in [0.3, 1.0] (synthetic calibration).
"""
from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path

import numpy as np
from scipy.stats import qmc

from .pipeline import solve_runner
from .runner_case import OperatingPoint

SEED = 20261223
ENVELOPE = {'flow_m3_s': (6.0, 15.0), 'opening': (0.3, 1.0)}


def design(n: int, seed: int = SEED) -> list[dict]:
    """Scrambled Sobol points (first n), deterministic for a seed; rounded to 3 decimals."""
    s = qmc.Sobol(d=2, scramble=True, seed=seed).random_base2(int(np.ceil(np.log2(max(2, n)))))[:n]
    lo = np.array([ENVELOPE['flow_m3_s'][0], ENVELOPE['opening'][0]])
    hi = np.array([ENVELOPE['flow_m3_s'][1], ENVELOPE['opening'][1]])
    pts = qmc.scale(s, lo, hi)
    return [{'flow_m3_s': round(float(q), 3), 'opening': round(float(o), 3)} for q, o in pts]


def case_id(p: dict, mesh: int, iterations: int) -> str:
    return 'r-' + hashlib.sha256(json.dumps({**p, 'mesh': mesh, 'it': iterations}, sort_keys=True).encode()).hexdigest()[:12]


def run_batch(root: Path, points: list[dict], mesh: int = 0, iterations: int = 1500, threads: int = 4, tag: str = 'doe') -> list[dict]:
    root.mkdir(parents=True, exist_ok=True)
    index_f = root / 'index.json'
    index = json.loads(index_f.read_text()) if index_f.exists() else {}
    for p in points:
        cid = case_id(p, mesh, iterations)
        if cid in index and index[cid]['status'] in ('accepted', 'rejected', 'failed'):
            continue
        t0 = time.time()
        rec = {'case_id': cid, 'tag': tag, 'inputs': p, 'mesh_level': mesh, 'iterations': iterations, 'started': time.time()}
        try:
            r = solve_runner(root / cid, OperatingPoint(p['flow_m3_s'], p['opening'], mesh, iterations), threads)
            acc = r['convergence']['accepted']
            rec.update(status='accepted' if acc else 'rejected', reason=None if acc else _why(r),
                       performance=r['performance'], checks=r['checks'], cavitation=r['cavitation_screening'],
                       gates=r['convergence']['gates'], mesh_quality=r['mesh_quality'], wall_time_s=r['wall_time_s'],
                       case_input_sha256=r['case_input_sha256'], geometry_sha256=r['geometry_sha256'])
        except Exception as e:  # quarantined: never used as a label
            rec.update(status='failed', reason=str(e)[-800:], wall_time_s=round(time.time() - t0, 1))
        index[cid] = rec
        index_f.write_text(json.dumps(index, indent=1))
        print(f"{cid} {p} -> {rec['status']} ({rec.get('wall_time_s')} s)", flush=True)
    return list(index.values())


def _why(r: dict) -> str:
    return ', '.join(k for k, g in r['convergence']['gates'].items() if not g.get('pass', True))


def group_split(records: list[dict], seed: int = SEED) -> dict[str, list[str]]:
    """Region split: k-means clusters of the normalised inputs; whole clusters go to train / validation / test
    (about 60/20/20 by count). Deterministic for a seed; returns case ids per split."""
    acc = [r for r in records if r['status'] == 'accepted' and r.get('tag') == 'doe']
    if len(acc) < 10:
        raise ValueError(f'only {len(acc)} accepted DOE cases: too few to split')
    X = np.array([[(r['inputs']['flow_m3_s'] - 6) / 9, (r['inputs']['opening'] - 0.3) / 0.7] for r in acc])
    k = max(5, min(10, len(acc) // 4))
    rng = np.random.default_rng(seed)
    C = X[rng.choice(len(X), k, replace=False)]
    for _ in range(100):
        lab = np.argmin(((X[:, None] - C[None]) ** 2).sum(-1), 1)
        C = np.array([X[lab == c].mean(0) if np.any(lab == c) else C[c] for c in range(k)])
    order = rng.permutation(k)
    split, counts, n = {}, {'train': 0, 'validation': 0, 'test': 0}, len(acc)
    for c in order:
        members = [acc[i]['case_id'] for i in np.flatnonzero(lab == c)]
        tgt = 'test' if counts['test'] < 0.2 * n else 'validation' if counts['validation'] < 0.2 * n else 'train'
        split.setdefault(tgt, []).extend(members)
        counts[tgt] += len(members)
    for key in ('train', 'validation', 'test'):
        split.setdefault(key, [])
    split['sha256'] = hashlib.sha256(json.dumps({k: sorted(v) for k, v in split.items()}, sort_keys=True).encode()).hexdigest()
    split['method'] = f'k-means region groups (k={k}, seed={seed}); whole groups per split'
    return split


if __name__ == '__main__':
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument('root'); ap.add_argument('--n', type=int, default=8); ap.add_argument('--skip', type=int, default=0)
    ap.add_argument('--mesh', type=int, default=0); ap.add_argument('--iterations', type=int, default=1500)
    a = ap.parse_args()
    pts = design(a.skip + a.n)[a.skip:]
    run_batch(Path(a.root), pts, a.mesh, a.iterations)
