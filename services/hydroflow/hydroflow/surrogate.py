"""
C5 scalar surrogate for HG-SYN-F1 (single geometry, fixed speed, same boundary-condition family).

Targets predicted: runner head H [m], runner torque T [N m], cavitation margin [Pa] (min blade absolute pressure
minus vapour pressure). Derived consistently: P = T omega, eta = P / (rho g Q H). Inputs: (Q, opening), standardised.
Model: Gaussian process, Matern 5/2 (ARD) + white noise, fitted on the TRAIN split only; hyper-parameters by
marginal likelihood; validation split for interval calibration (scale factor), test split reported once.
Baseline for comparison: piecewise-linear interpolation (scipy LinearNDInterpolator, nearest outside the hull).
Serialisation: JSON (kernel parameters, scaled training data, alpha and Cholesky factor) - no pickle.
"""
from __future__ import annotations

import hashlib
import json
import math
import time
from pathlib import Path

import numpy as np
from scipy.interpolate import LinearNDInterpolator, NearestNDInterpolator
from scipy.linalg import cho_solve
from sklearn.gaussian_process import GaussianProcessRegressor
from sklearn.gaussian_process.kernels import ConstantKernel, Matern, WhiteKernel

from .dataset import ENVELOPE
from .geometry import G, RHO, Duty

TARGETS = ('runner_head_m', 'torque_n_m', 'cavitation_margin_pa')
OMEGA = Duty().omega
Z90 = 1.6448536


def _xy(records: list[dict]) -> tuple[np.ndarray, dict[str, np.ndarray]]:
    X = np.array([[r['inputs']['flow_m3_s'], r['inputs']['opening']] for r in records], float)
    Y = {'runner_head_m': np.array([r['performance']['runner_head_m'] for r in records]),
         'torque_n_m': np.array([r['performance']['torque_n_m'] for r in records]),
         'cavitation_margin_pa': np.array([r['cavitation']['margin_pa'] for r in records])}
    return X, Y


def _matern52(A: np.ndarray, B: np.ndarray, ls: np.ndarray) -> np.ndarray:
    d = np.sqrt((((A[:, None, :] - B[None, :, :]) / ls) ** 2).sum(-1))
    s = math.sqrt(5) * d
    return (1 + s + s * s / 3) * np.exp(-s)


class Model:
    """Numpy predictor reconstructed from the JSON artefact."""

    def __init__(self, art: dict):
        self.art = art
        self.x_mu, self.x_sd = np.array(art['x_mean']), np.array(art['x_std'])
        self.Xs = np.array(art['x_train_scaled'])
        self.t = art['targets']

    def scaled(self, X: np.ndarray) -> np.ndarray:
        return (np.atleast_2d(X) - self.x_mu) / self.x_sd

    def predict(self, X: np.ndarray) -> dict[str, tuple[np.ndarray, np.ndarray]]:
        Xs = self.scaled(X)
        out = {}
        for name, t in self.t.items():
            K = t['amplitude'] * _matern52(Xs, self.Xs, np.array(t['length_scales']))
            mu = K @ np.array(t['alpha'])
            L = np.array(t['L'])
            v = cho_solve((L, True), K.T)
            var = np.maximum(t['amplitude'] - np.einsum('ij,ji->i', K, v), 1e-12)
            sd = np.sqrt(var) * t['y_std'] * t.get('interval_scale', 1.0)
            out[name] = (mu * t['y_std'] + t['y_mean'], sd)
        return out

    def support_distance(self, X: np.ndarray) -> np.ndarray:
        Xs = self.scaled(X)
        return np.sqrt(((Xs[:, None, :] - self.Xs[None]) ** 2).sum(-1)).min(1)

    def evaluate(self, X: np.ndarray) -> list[dict]:
        X = np.atleast_2d(X)
        pr = self.predict(X)
        dist = self.support_distance(X)
        res = []
        for i, (q, o) in enumerate(X):
            H, sH = pr['runner_head_m'][0][i], pr['runner_head_m'][1][i]
            T, sT = pr['torque_n_m'][0][i], pr['torque_n_m'][1][i]
            C, sC = pr['cavitation_margin_pa'][0][i], pr['cavitation_margin_pa'][1][i]
            P = T * OMEGA
            eta = P / (RHO * G * q * H) if H > 0 else float('nan')
            # first-order propagation of the head/torque uncertainty into eta (independent errors assumed)
            s_eta = abs(eta) * math.sqrt((sT / T) ** 2 + (sH / H) ** 2) if T > 0 and H > 0 else float('nan')
            in_env = ENVELOPE['flow_m3_s'][0] <= q <= ENVELOPE['flow_m3_s'][1] and ENVELOPE['opening'][0] <= o <= ENVELOPE['opening'][1]
            ood = (not in_env) or dist[i] > self.art['ood']['max_support_distance']
            res.append({'flow_m3_s': float(q), 'opening': float(o), 'runner_head_m': float(H), 'runner_head_sd': float(sH),
                        'torque_n_m': float(T), 'torque_sd': float(sT), 'shaft_power_w': float(P), 'shaft_power_sd': float(sT * OMEGA),
                        'runner_efficiency': float(eta), 'runner_efficiency_sd': float(s_eta),
                        'cavitation_margin_pa': float(C), 'cavitation_margin_sd': float(sC),
                        'support_distance': float(dist[i]), 'in_envelope': in_env, 'out_of_distribution': bool(ood),
                        'provenance': 'surrogate predicted (GPR)'})
        return res


def _fit_gp(Xs: np.ndarray, y: np.ndarray, seed: int) -> tuple[dict, GaussianProcessRegressor]:
    ym, ysd = float(y.mean()), float(y.std() or 1.0)
    k = ConstantKernel(1.0, (1e-2, 1e2)) * Matern(length_scale=[0.5, 0.5], length_scale_bounds=(0.05, 20), nu=2.5) \
        + WhiteKernel(1e-3, (1e-8, 1e-1))
    gp = GaussianProcessRegressor(k, normalize_y=False, n_restarts_optimizer=8, random_state=seed)
    gp.fit(Xs, (y - ym) / ysd)
    kk = gp.kernel_
    amp, ls, noise = float(kk.k1.k1.constant_value), np.atleast_1d(kk.k1.k2.length_scale).tolist(), float(kk.k2.noise_level)
    # Predictor uses the signal kernel (noise only on the diagonal of the training covariance).
    K = amp * _matern52(Xs, Xs, np.array(ls)) + noise * np.eye(len(Xs))
    L = np.linalg.cholesky(K)
    alpha = cho_solve((L, True), (y - ym) / ysd)
    return {'amplitude': amp, 'length_scales': ls, 'noise': noise, 'y_mean': ym, 'y_std': ysd,
            'alpha': alpha.tolist(), 'L': L.tolist(), 'log_marginal_likelihood': float(gp.log_marginal_likelihood_value_)}, gp


def train(records: list[dict], split: dict, seed: int = 20261223) -> dict:
    by = {r['case_id']: r for r in records}
    tr = [by[c] for c in split['train']]
    va = [by[c] for c in split['validation']]
    te = [by[c] for c in split['test']]
    Xtr, Ytr = _xy(tr)
    mu, sd = Xtr.mean(0), Xtr.std(0)
    Xs = (Xtr - mu) / sd
    targets = {}
    for name in TARGETS:
        targets[name], _ = _fit_gp(Xs, Ytr[name], seed)
    art = {'model_id': '', 'kind': 'GPR Matern52 ARD + white noise', 'geometry_id': 'HG-SYN-F1',
           'geometry_sha256': tr[0]['geometry_sha256'], 'features': ['flow_m3_s', 'opening'], 'fixed_speed_rpm': Duty().speed_rpm,
           'x_mean': mu.tolist(), 'x_std': sd.tolist(), 'x_train_scaled': Xs.tolist(), 'targets': targets,
           'train_case_ids': split['train'], 'split_sha256': split['sha256'], 'seed': seed, 'trained_at': time.time()}
    # OOD threshold: largest nearest-neighbour distance inside the training set x 1.5 (support radius).
    D = np.sqrt(((Xs[:, None] - Xs[None]) ** 2).sum(-1)) + np.eye(len(Xs)) * 1e9
    art['ood'] = {'max_support_distance': float(1.5 * D.min(1).max()), 'rule': 'outside registry envelope OR nearest training point beyond 1.5x the training nearest-neighbour spacing'}
    m = Model(art)
    # Calibrate 90 % intervals on the validation split (scale so that empirical coverage >= 90 %).
    if va:
        Xv, Yv = _xy(va)
        pv = m.predict(Xv)
        for name in TARGETS:
            z = np.abs(Yv[name] - pv[name][0]) / np.maximum(pv[name][1], 1e-12)
            art['targets'][name]['interval_scale'] = float(max(1.0, np.quantile(z, 0.9) / Z90))
        m = Model(art)
    art['metrics'] = {'validation': _metrics(m, va), 'test': _metrics(m, te), 'baseline_test': _baseline_metrics(tr, te),
                      'n_train': len(tr), 'n_validation': len(va), 'n_test': len(te)}
    t0 = time.perf_counter()
    for _ in range(200):
        m.evaluate(np.array([[12.0, 0.6]]))
    art['metrics']['inference_latency_ms'] = (time.perf_counter() - t0) / 200 * 1e3
    art['targets_declared'] = {'efficiency_mae_pp': 1.0, 'power_rel_error': 0.02, 'torque_rel_error': 0.03,
                               'aggregation': 'mean absolute (pp) / mean relative error on the test split, plus maximum',
                               'declared': 'before seeing test results (HydroFlow spec C0.05)'}
    tm = art['metrics']['test']
    art['deployable'] = bool(tm and tm['efficiency_mae_pp'] <= 1.0 and tm['power_mean_rel_error'] <= 0.02 and tm['torque_mean_rel_error'] <= 0.03)
    art['model_id'] = 'gpr-' + hashlib.sha256(json.dumps({k: art[k] for k in ('targets', 'split_sha256', 'x_mean')}, sort_keys=True).encode()).hexdigest()[:12]
    return art


def _metrics(m: Model, recs: list[dict]) -> dict:
    if not recs:
        return {}
    X, Y = _xy(recs)
    ev = m.evaluate(X)
    pr = m.predict(X)
    eta_t = np.array([r['performance']['runner_hydraulic_efficiency'] for r in recs])
    P_t = np.array([r['performance']['shaft_power_w'] for r in recs])
    eta_p = np.array([e['runner_efficiency'] for e in ev])
    P_p = np.array([e['shaft_power_w'] for e in ev])
    T_t, T_p = Y['torque_n_m'], pr['torque_n_m'][0]
    cover = {n: float(np.mean(np.abs(Y[n] - pr[n][0]) <= Z90 * pr[n][1])) for n in TARGETS}
    width = {n: float(np.mean(2 * Z90 * pr[n][1])) for n in TARGETS}
    worst = int(np.argmax(np.abs(eta_p - eta_t)))
    return {'efficiency_mae_pp': float(np.mean(np.abs(eta_p - eta_t)) * 100), 'efficiency_max_err_pp': float(np.max(np.abs(eta_p - eta_t)) * 100),
            'efficiency_bias_pp': float(np.mean(eta_p - eta_t) * 100),
            'power_mean_rel_error': float(np.mean(np.abs(P_p - P_t) / np.maximum(np.abs(P_t), 1e5))),
            'power_max_rel_error': float(np.max(np.abs(P_p - P_t) / np.maximum(np.abs(P_t), 1e5))),
            'torque_mean_rel_error': float(np.mean(np.abs(T_p - T_t) / np.maximum(np.abs(T_t), 1e3))),
            'head_rmse_m': float(np.sqrt(np.mean((pr['runner_head_m'][0] - Y['runner_head_m']) ** 2))),
            'interval_90_coverage': cover, 'interval_90_mean_width': width,
            'worst_case': {'case_id': recs[worst]['case_id'], 'inputs': recs[worst]['inputs'], 'efficiency_error_pp': float((eta_p - eta_t)[worst] * 100)},
            'denominator_floor': {'power_w': 1e5, 'torque_n_m': 1e3}}


def _baseline_metrics(train: list[dict], test: list[dict]) -> dict:
    if not test:
        return {}
    Xtr, Ytr = _xy(train)
    Xte, Yte = _xy(test)
    sc = np.array([9.0, 0.7])

    def interp(y):
        lin = LinearNDInterpolator(Xtr / sc, y)
        near = NearestNDInterpolator(Xtr / sc, y)
        v = lin(Xte / sc)
        return np.where(np.isnan(v), near(Xte / sc), v)
    H, T = interp(Ytr['runner_head_m']), interp(Ytr['torque_n_m'])
    eta_p = T * OMEGA / (RHO * G * Xte[:, 0] * H)
    eta_t = np.array([r['performance']['runner_hydraulic_efficiency'] for r in test])
    P_t = np.array([r['performance']['shaft_power_w'] for r in test])
    return {'method': 'piecewise-linear interpolation (nearest outside the convex hull)',
            'efficiency_mae_pp': float(np.mean(np.abs(eta_p - eta_t)) * 100),
            'power_mean_rel_error': float(np.mean(np.abs(T * OMEGA - P_t) / np.maximum(np.abs(P_t), 1e5)))}


if __name__ == '__main__':
    import sys
    from .dataset import group_split
    root = Path(sys.argv[1])
    recs = list(json.loads((root / 'index.json').read_text()).values())
    split = group_split(recs)
    art = train(recs, split)
    (root / 'split.json').write_text(json.dumps(split, indent=1))
    (root / f"{art['model_id']}.json").write_text(json.dumps(art))
    print(json.dumps({'model_id': art['model_id'], 'metrics': art['metrics'], 'deployable': art['deployable']}, indent=1))
