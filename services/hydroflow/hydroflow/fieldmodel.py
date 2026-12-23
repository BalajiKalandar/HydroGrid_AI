"""
C8 field AI baseline: proper orthogonal decomposition (POD) of solved blade-to-blade pressure planes plus a
Gaussian-process regression of the POD coefficients on the operating point (Q, opening).

Scope and honesty rules:
- Trained only on accepted DOE cases of one geometry and one mesh level (identical plane shape); same region
  group split as the scalar surrogate, so the test set is a held-out operating region.
- Predeclared target (fixed before any training): test normalised RMSE <= 5 % of each true plane's 2-98 %
  pressure range, and better than the train-mean-field baseline. Otherwise the model is reported as not
  deployable and its predictions are refused.
- Predictions are labelled 'AI field estimate (POD+GPR)'. They are never presented as CFD.
"""
from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path

import numpy as np
from sklearn.gaussian_process import GaussianProcessRegressor
from sklearn.gaussian_process.kernels import ConstantKernel, Matern, WhiteKernel

SPANS = (0.1, 0.5, 0.9)
TARGET_NRMSE = 0.05
ENERGY = 0.999
MAX_MODES = 8


def _planes(case_dir: Path) -> tuple[np.ndarray, list]:
    f = json.loads((case_dir / 'hydroflow' / 'fields.json').read_text())
    by = {p['span']: p for p in f['planes']}
    stack = np.stack([np.asarray(by[s]['p_pa'], float) for s in SPANS])
    return stack, [{'span': s, 'm': by[s]['m'], 'rtheta': by[s]['rtheta'], 'r': by[s]['r']} for s in SPANS]


def _nrmse(pred: np.ndarray, true: np.ndarray) -> float:
    """Mean over spans of RMSE / (p98 - p2) of the true plane."""
    out = []
    for a, b in zip(pred, true):
        lo, hi = np.percentile(b, [2, 98])
        out.append(float(np.sqrt(np.mean((a - b) ** 2)) / max(hi - lo, 1e-9)))
    return float(np.mean(out))


def train_fields(records: list[dict], split: dict, cases_root: Path, seed: int = 20261223) -> dict:
    by = {r['case_id']: r for r in records}
    sets = {k: [by[c] for c in split[k] if c in by] for k in ('train', 'validation', 'test')}
    tr = sets['train'] + sets['validation']  # POD has no tuned hyperparameter beyond the energy rule
    if len(tr) < 6 or not sets['test']:
        raise ValueError(f'too few cases for a field model (train+validation {len(tr)}, test {len(sets["test"])})')
    F, coords = [], None
    for r in tr:
        st, c = _planes(cases_root / r['case_id'])
        F.append(st)
        coords = coords or c
    shape = F[0].shape
    if any(f.shape != shape for f in F):
        raise ValueError('plane shapes differ (mixed mesh levels); field model needs one mesh level')
    A = np.stack([f.ravel() for f in F])
    mean = A.mean(0)
    U, S, Vt = np.linalg.svd(A - mean, full_matrices=False)
    energy = np.cumsum(S ** 2) / np.sum(S ** 2)
    r = int(min(MAX_MODES, np.searchsorted(energy, ENERGY) + 1, len(tr) - 1))
    modes = Vt[:r]
    coef = (A - mean) @ modes.T
    X = np.array([[x['inputs']['flow_m3_s'], x['inputs']['opening']] for x in tr])
    mu, sd = X.mean(0), X.std(0)
    Xs = (X - mu) / sd
    kern = _base_kernel()
    gps = []
    for i in range(r):
        y = coef[:, i]
        s = y.std() or 1.0
        gp = GaussianProcessRegressor(kern, normalize_y=False, random_state=seed, n_restarts_optimizer=3).fit(Xs, y / s)
        gps.append((gp, s))

    def predict(q: float, o: float) -> np.ndarray:
        x = (np.array([[q, o]]) - mu) / sd
        c = np.array([gp.predict(x)[0] * s for gp, s in gps])
        return (mean + c @ modes).reshape(shape)

    test, base, proj, held = [], [], [], {}
    for x in sets['test']:
        true, _ = _planes(cases_root / x['case_id'])
        pr = predict(x['inputs']['flow_m3_s'], x['inputs']['opening'])
        test.append(_nrmse(pr, true))
        held[x['case_id']] = {'inputs': x['inputs'], 'nrmse': test[-1], 'p_pa': pr.round(1).tolist()}
        base.append(_nrmse(mean.reshape(shape), true))
        a = true.ravel() - mean
        proj.append(_nrmse((mean + (a @ modes.T) @ modes).reshape(shape), true))
    metrics = {'test_nrmse_mean': float(np.mean(test)), 'test_nrmse_max': float(np.max(test)),
               'baseline_mean_field_nrmse': float(np.mean(base)), 'projection_floor_nrmse': float(np.mean(proj)),
               'n_train': len(tr), 'n_test': len(sets['test']), 'modes': r, 'energy_captured': float(energy[r - 1])}
    deployable = metrics['test_nrmse_mean'] <= TARGET_NRMSE and metrics['test_nrmse_mean'] < metrics['baseline_mean_field_nrmse']
    art = {'kind': 'POD + GPR (Matern 5/2 ARD) on blade-to-blade static pressure planes', 'spans': list(SPANS), 'shape': list(shape),
           'target_declared': {'test_nrmse_mean_max': TARGET_NRMSE, 'must_beat': 'train-mean field'},
           'metrics': metrics, 'deployable': bool(deployable), 'split_sha256': split['sha256'],
           'train_case_ids': [x['case_id'] for x in tr], 'test_case_ids': [x['case_id'] for x in sets['test']],
           'x_mean': mu.tolist(), 'x_std': sd.tolist(), 'mean': mean.tolist(), 'modes': modes.tolist(),
           'gp': [{'scale': s, 'kernel': str(gp.kernel_), 'theta': gp.kernel_.theta.tolist(), 'X': Xs.tolist(),
                   'alpha': gp.alpha_.ravel().tolist()} for gp, s in gps],
           'coords': coords, 'test_predictions': held, 'trained_at': time.time(), 'seed': seed}
    art['model_id'] = 'pod-' + hashlib.sha256(json.dumps({'split': split['sha256'], 'shape': shape, 'r': r, 'seed': seed}).encode()).hexdigest()[:12]
    D = np.sqrt(((Xs[:, None] - Xs[None]) ** 2).sum(-1)) + np.eye(len(Xs)) * 1e9
    art['ood'] = {'max_support_distance': float(1.5 * D.min(1).max()),
                  'rule': 'outside the DOE envelope OR nearest training point beyond 1.5x the training nearest-neighbour spacing'}
    # Consistency: the stored-artifact posterior must reproduce the in-memory one.
    fm = FieldModel(art)
    x0 = tr[0]['inputs']
    art['metrics']['artifact_consistency_max_abs_pa'] = float(np.abs(fm.predict(x0['flow_m3_s'], x0['opening']) - predict(x0['flow_m3_s'], x0['opening'])).max())
    return art


def summary(art: dict) -> dict:
    return {k: art[k] for k in ('model_id', 'kind', 'spans', 'shape', 'target_declared', 'metrics', 'deployable', 'split_sha256',
                                'train_case_ids', 'test_case_ids', 'ood', 'trained_at')}


def _base_kernel():
    return ConstantKernel(1.0) * Matern(length_scale=[1.0, 1.0], nu=2.5) + WhiteKernel(1e-4)


class FieldModel:
    """Posterior mean rebuilt from the stored artifact: k(x, X_train) @ alpha with the fitted hyperparameters."""

    def __init__(self, art: dict):
        self.art = art
        self.mean = np.asarray(art['mean'])
        self.modes = np.asarray(art['modes'])
        self.mu, self.sd = np.asarray(art['x_mean']), np.asarray(art['x_std'])
        self.gps = [(_base_kernel().clone_with_theta(np.asarray(g['theta'])).k1, np.asarray(g['X']), np.asarray(g['alpha']), g['scale'])
                    for g in art['gp']]

    def distance(self, q: float, o: float) -> float:
        x = (np.array([q, o]) - self.mu) / self.sd
        return float(np.sqrt(((np.asarray(self.gps[0][1]) - x) ** 2).sum(1)).min())

    def predict(self, q: float, o: float) -> np.ndarray:
        x = (np.array([[q, o]]) - self.mu) / self.sd
        c = [float((k(x, X) @ alpha)[0]) * s for k, X, alpha, s in self.gps]
        return (self.mean + np.asarray(c) @ self.modes).reshape(self.art['shape'])
