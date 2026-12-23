"""
Post-processing of a solved HG-SYN-F1 runner case: performance, convergence gates, independent checks,
pressure-based cavitation screening and compact field artefacts for the viewer.

Definitions (SI, whole runner = Z passages):
  H_r   = (mass-flow-weighted total head in - out) across the runner control volume  [m]
          (p* kinematic piezometric pressure, so p*/g + |c|^2/2g includes elevation)
  T     = runner torque about +z from wall pressure + viscous forces (forces function object)
  P     = T * omega;  eta_h = P / (rho g Q H_r);  loss power = rho g Q H_r - P
  Euler check: T_euler = rho * sum(phi_in * (r x c)_z) - ... (angular momentum flux), independent of wall forces.
"""
from __future__ import annotations

import json
import math
import re
from pathlib import Path

import numpy as np

from .geometry import G, RHO

# Synthetic site assumptions for absolute pressure (owner-approved review list; documented, not survey data).
P_ATM_PA = 101325 * (1 - 2.25577e-5 * 525.0) ** 5.25588      # tailwater elevation ~525 m
SUBMERGENCE_M = 2.0                                          # runner-outlet plane below tailwater (synthetic)
DRAFT_TUBE_RECOVERY = 0.80                                   # replaced by the G1 draft-tube CFD value when available
P_VAPOUR_PA = 2339.0                                         # water at 20 degC


# ---------------------------------------------------------------- OpenFOAM ascii readers
def _list_after(text: str, start: int, vector: bool) -> tuple[np.ndarray, int]:
    m = re.compile(r'(\d+)\s*\(').search(text, start)
    n = int(m.group(1))
    i, depth = m.end(), 1
    j = i
    while depth:
        c = text[j]
        depth += (c == '(') - (c == ')')
        j += 1
    body = text[i:j - 1]
    arr = np.array(body.replace('(', ' ').replace(')', ' ').split(), float)
    return (arr.reshape(n, 3) if vector else arr.reshape(n)), j


def read_field(path: Path, vector: bool, ncells: int) -> tuple[np.ndarray, dict[str, np.ndarray]]:
    t = path.read_text()
    m = re.search(r'internalField\s+(uniform|nonuniform)', t)
    if m.group(1) == 'uniform':
        v = re.search(r'internalField\s+uniform\s+(\([^)]*\)|[-+0-9.eE]+)', t).group(1)
        val = np.array(v.strip('()').split(), float)
        internal = np.tile(val, (ncells, 1)) if vector else np.full(ncells, float(val[0]))
        pos = m.end()
    else:
        internal, pos = _list_after(t, m.end(), vector)
    patches = {}
    bf = t.index('boundaryField', pos)
    for pm in re.finditer(r'\n    (\w+)\n    \{(.*?)\n    \}', t[bf:], flags=re.S):
        name, body = pm.group(1), pm.group(2)
        vm = re.search(r'value\s+nonuniform', body)
        if vm:
            patches[name], _ = _list_after(body, vm.end(), vector)
        else:
            um = re.search(r'value\s+uniform\s+(\([^)]*\)|[-+0-9.eE]+)', body)
            if um:
                val = np.array(um.group(1).strip('()').split(), float)
                patches[name] = val if vector else float(val[0])
    return internal, patches


def read_dat(path: Path) -> np.ndarray:
    rows = [l.replace('(', ' ').replace(')', ' ').split() for l in path.read_text().splitlines() if l and not l.startswith('#')]
    return np.array([[float(x) for x in r] for r in rows]) if rows else np.zeros((0, 2))


def history(case: Path, fo: str, fname: str) -> np.ndarray:
    parts = sorted((case / 'postProcessing' / fo).glob(f'*/{fname}'), key=lambda p: float(p.parent.name))
    arrs = [read_dat(p) for p in parts]
    arrs = [a for a in arrs if len(a)]
    if not arrs:
        return np.zeros((0, 2))
    a = np.concatenate(arrs)
    _, idx = np.unique(a[:, 0], return_index=True)
    return a[idx]


def residuals(case: Path) -> dict[str, list]:
    out = {}
    pat = re.compile(r'Solving for (Ux|Uy|Uz|p|k|omega), Initial residual = ([-+0-9.eE]+)')
    it = 0
    seen = set()
    for line in (case / 'log.simpleFoam').read_text(errors='replace').splitlines():
        if line.startswith('Time = '):
            it = int(line.split('=')[1]); seen = set(); continue
        m = pat.search(line)
        if m and m.group(1) not in seen:               # first (initial) solve per field per iteration
            seen.add(m.group(1))
            out.setdefault(m.group(1), []).append((it, float(m.group(2))))
    return out


# ---------------------------------------------------------------- analysis
def analyse(case: Path) -> dict:
    setup = json.loads((case / 'hydroflow/setup.json').read_text())
    grid = json.loads((case / 'hydroflow/grid.json').read_text())
    pts = np.load(case / 'hydroflow/points.npy').astype(float)
    Z, om, Q = setup['blades'], setup['omega_rad_s'], setup['operating_point']['flow_m3_s']
    Ni, Nj, Nk = pts.shape[0] - 1, pts.shape[1] - 1, pts.shape[2] - 1
    ncells = Ni * Nj * Nk

    mom = history(case, 'torque', 'moment.dat')        # time, total(xyz), pressure(xyz), viscous(xyz)
    hin = history(case, 'inletH', 'surfaceFieldValue.dat')
    hout = history(case, 'outletH', 'surfaceFieldValue.dat')
    fin = history(case, 'fluxIn', 'surfaceFieldValue.dat')
    fout = history(case, 'flux', 'surfaceFieldValue.dat')
    it = mom[:, 0]
    torque_hist = Z * mom[:, 3]
    head_hist = (hin[:, 1] - hout[:, 1]) / G
    last = it[-1]
    window = it >= last - 200

    def stability(v: np.ndarray) -> float:
        w = v[window]
        return float((w.max() - w.min()) / max(abs(w.mean()), 1e-12))

    # Steady RANS on this mesh settles into a small bounded iterative oscillation; a single last-iteration sample
    # is biased by the phase of that oscillation. Report window means; the half-range is the iterative uncertainty.
    T = float(torque_hist[window].mean())
    H = float(head_hist[window].mean())
    iterative_uncertainty = {'torque_rel': stability(torque_hist) / 2, 'head_rel': stability(head_hist) / 2,
                             'method': 'half peak-to-peak range over the final 200 iterations, relative to the window mean'}
    P = T * om
    hyd = RHO * G * Q * H
    eta = P / hyd if hyd > 0 else float('nan')
    imbalance = float(abs(fin[-1, 1] + fout[-1, 1]) / abs(fin[-1, 1]))

    # Independent angular-momentum (Euler) check from the solved boundary fields.
    tdir = max((d for d in case.iterdir() if re.fullmatch(r'\d+', d.name) and d.name != '0'), key=lambda d: int(d.name))
    U, Ub = read_field(tdir / 'U', True, ncells)
    p, pb = read_field(tdir / 'p', False, ncells)
    phi_t = (tdir / 'phi').read_text()
    phib = {}
    for name in ('inlet', 'outlet'):
        mm = re.search(rf'\n    {name}\n    {{(.*?)\n    }}', phi_t[phi_t.index('boundaryField'):], flags=re.S)
        vm = re.search(r'value\s+nonuniform', mm.group(1))
        phib[name] = _list_after(mm.group(1), vm.end(), False)[0] if vm else np.zeros(0)

    def face_centres(side: str) -> np.ndarray:
        P_ = pts[0] if side == 'inlet' else pts[-1]
        c = 0.25 * (P_[:-1, :-1] + P_[1:, :-1] + P_[1:, 1:] + P_[:-1, 1:])
        return c.reshape(-1, 3, order='F')

    def ang_flux(side: str) -> float:
        c = face_centres(side)
        u = Ub[side] if isinstance(Ub.get(side), np.ndarray) and Ub[side].ndim == 2 else None
        if u is None:  # inletOutlet stores value; fall back to adjacent cells
            cells = U.reshape(Nk, Nj, Ni, 3).transpose(2, 1, 0, 3)
            u = (cells[0] if side == 'inlet' else cells[-1]).reshape(-1, 3, order='F')
        rcu = c[:, 0] * u[:, 1] - c[:, 1] * u[:, 0]
        return float(np.sum(phib[side] * rcu))

    T_euler = -RHO * Z * (ang_flux('inlet') + ang_flux('outlet'))      # outward fluxes; fluid loses r*cu
    euler_gap = abs(T - T_euler) / abs(T) if T else float('nan')

    # Cell-centred fields on the structured (i, j, k) layout.
    Uc = U.reshape(Nk, Nj, Ni, 3).transpose(2, 1, 0, 3)
    pc = p.reshape(Nk, Nj, Ni).transpose(2, 1, 0)
    cc = (pts[:-1, :-1, :-1] + pts[1:, :-1, :-1] + pts[:-1, 1:, :-1] + pts[:-1, :-1, 1:] + pts[1:, 1:, :-1]
          + pts[1:, :-1, 1:] + pts[:-1, 1:, 1:] + pts[1:, 1:, 1:]) / 8
    z = cc[..., 2]
    # Static pressure relative to the outlet mean (Pa): p = rho (p* - g z) referenced to the outlet plane.
    out_mean = float(np.mean(pb['outlet'])) if isinstance(pb.get('outlet'), np.ndarray) else float(np.mean(pc[-1]))
    z_out = float(np.mean(cc[-1, :, :, 2]))
    p_static_rel = RHO * ((pc - out_mean) - G * (z - z_out))
    # Absolute pressure screening: outlet plane at SUBMERGENCE below tailwater, draft tube recovers part of c_out^2/2.
    c_out = float(np.mean(np.linalg.norm(Uc[-1], axis=-1)))
    p_out_abs = P_ATM_PA + RHO * G * SUBMERGENCE_M - RHO * DRAFT_TUBE_RECOVERY * 0.5 * c_out ** 2
    i_le, i_te = grid['i_le'], grid['i_te']
    blade_cells = np.concatenate([p_static_rel[i_le:i_te, 0, :].ravel(), p_static_rel[i_le:i_te, -1, :].ravel()])
    p_min_abs = p_out_abs + float(blade_cells.min())
    nonzero_outlet_swirl = float(np.mean(np.abs(Uc[-1, :, :, 0] * (-cc[-1, :, :, 1] / np.hypot(cc[-1, :, :, 0], cc[-1, :, :, 1])) + Uc[-1, :, :, 1] * (cc[-1, :, :, 0] / np.hypot(cc[-1, :, :, 0], cc[-1, :, :, 1])))))

    res = residuals(case)
    final_res = {k: v[-1][1] for k, v in res.items()}
    gates = {
        'torque_stability_last200': {'value': stability(torque_hist), 'target': 0.005},
        'head_stability_last200': {'value': stability(head_hist), 'target': 0.005},
        'mass_imbalance': {'value': imbalance, 'target': 0.001},
        'euler_torque_gap': {'value': euler_gap, 'target': 0.03},
        'efficiency_in_0_1': {'value': eta, 'target': 'generating: 0 < eta < 1'},
        'positive_generating_torque': {'value': T, 'target': '> 0'},
    }
    ok = (gates['torque_stability_last200']['value'] <= 0.005 and gates['head_stability_last200']['value'] <= 0.005
          and imbalance <= 0.001 and euler_gap <= 0.03 and 0 < eta < 1 and T > 0)
    for g in gates.values():
        if isinstance(g['target'], float):
            g['pass'] = bool(g['value'] <= g['target'])
    gates['efficiency_in_0_1']['pass'] = bool(0 < eta < 1)
    gates['positive_generating_torque']['pass'] = bool(T > 0)

    result = {
        'case_input_sha256': setup['case_input_sha256'], 'geometry_sha256': setup['geometry_sha256'],
        'operating_point': setup['operating_point'], 'alpha_deg': setup['alpha_deg_from_tangential'],
        'iterations': int(last), 'mesh_cells': setup['mesh']['cells'],
        'performance': {
            'flow_m3_s': Q, 'runner_head_m': H, 'torque_n_m': T, 'shaft_power_w': P,
            'runner_hydraulic_efficiency': eta, 'hydraulic_power_w': hyd, 'loss_power_w': hyd - P,
            'electrical_power_estimate_w': None,     # filled by the machine model (generator efficiency) downstream
            'speed_rpm': setup['speed_rpm'], 'outlet_mean_swirl_velocity_m_s': nonzero_outlet_swirl,
            'outlet_mean_velocity_m_s': c_out,
        },
        'checks': {'euler_torque_n_m': T_euler, 'euler_gap': euler_gap, 'mass_imbalance': imbalance,
                   'iterative_uncertainty': iterative_uncertainty, 'reported_values': 'mean over the final 200 iterations',
                   'final_initial_residuals': final_res},
        'cavitation_screening': {
            'method': 'pressure-based screening only (not a cavitation prediction)', 'p_atm_pa': P_ATM_PA,
            'submergence_m': SUBMERGENCE_M, 'draft_tube_recovery': DRAFT_TUBE_RECOVERY, 'p_vapour_pa': P_VAPOUR_PA,
            'outlet_abs_pressure_pa': p_out_abs, 'min_blade_abs_pressure_pa': p_min_abs,
            'margin_pa': p_min_abs - P_VAPOUR_PA, 'below_vapour_pressure': bool(p_min_abs < P_VAPOUR_PA),
            'note': 'first-cell pressure next to blade surfaces; synthetic setting and draft-tube recovery',
        },
        'convergence': {'gates': gates, 'accepted': bool(ok)},
        'history': {'iteration': it.tolist(), 'torque_n_m': torque_hist.tolist(), 'runner_head_m': head_hist.tolist()},
        'residuals': {k: v[::max(1, len(v) // 300)] for k, v in res.items()},
    }
    export_fields(case, pts, Uc, p_static_rel, setup, grid, om)
    return result


def export_fields(case: Path, pts: np.ndarray, Uc: np.ndarray, p_rel: np.ndarray, setup: dict, grid: dict, om: float) -> None:
    """Compact JSON for the viewer: blade-to-blade planes, meridional averages, blade loading, 3D surfaces."""
    Ni, Nj, Nk = Uc.shape[:3]
    cc = (pts[:-1, :-1, :-1] + pts[1:, :-1, :-1] + pts[:-1, 1:, :-1] + pts[:-1, :-1, 1:] + pts[1:, 1:, :-1]
          + pts[1:, :-1, 1:] + pts[:-1, 1:, 1:] + pts[1:, 1:, 1:]) / 8
    x, y, z = cc[..., 0], cc[..., 1], cc[..., 2]
    r = np.hypot(x, y)
    th = np.unwrap(np.arctan2(y, x), axis=1)
    er = np.stack([x / r, y / r], -1)
    et = np.stack([-y / r, x / r], -1)
    cr = Uc[..., 0] * er[..., 0] + Uc[..., 1] * er[..., 1]
    cu = Uc[..., 0] * et[..., 0] + Uc[..., 1] * et[..., 1]
    cz = Uc[..., 2]
    wu = cu - om * r
    # meridional length along each (j,k) line
    dm = np.sqrt(np.diff(r, axis=0) ** 2 + np.diff(z, axis=0) ** 2)
    m = np.concatenate([np.zeros((1, Nj, Nk)), np.cumsum(dm, axis=0)], axis=0)
    cmag = np.linalg.norm(Uc, axis=-1)
    wmag = np.sqrt(cr ** 2 + cz ** 2 + wu ** 2)
    # meridional velocity component along the local streamline direction (sign: downstream positive)
    tm = np.stack([np.gradient(r, axis=0), np.gradient(z, axis=0)], -1)
    tm /= np.linalg.norm(tm, axis=-1, keepdims=True) + 1e-12
    cmer = cr * tm[..., 0] + cz * tm[..., 1]
    planes = []
    for frac in (0.1, 0.5, 0.9):
        k = min(Nk - 1, int(round(frac * (Nk - 1))))
        rr = r[:, :, k]
        planes.append({'span': frac, 'k': k, 'm': m[:, :, k].round(5).tolist(), 'rtheta': (rr * th[:, :, k]).round(5).tolist(), 'r': rr.round(5).tolist(),
                       'p_pa': p_rel[:, :, k].round(1).tolist(), 'c_m_s': cmag[:, :, k].round(3).tolist(),
                       'w_m_s': wmag[:, :, k].round(3).tolist(),
                       'w_m_component': cmer[:, :, k].round(3).tolist(), 'w_theta_component': wu[:, :, k].round(3).tolist()})
    meridional = {'r': r.mean(1).round(5).tolist(), 'z': z.mean(1).round(5).tolist(), 'p_pa': p_rel.mean(1).round(1).tolist(),
                  'cm_m_s': cmer.mean(1).round(3).tolist(), 'cu_m_s': cu.mean(1).round(3).tolist(), 'c_m_s': cmag.mean(1).round(3).tolist()}
    i_le, i_te = grid['i_le'], grid['i_te']
    loading = []
    for frac in (0.1, 0.5, 0.9):
        k = min(Nk - 1, int(round(frac * (Nk - 1))))
        mm = m[i_le:i_te, 0, k]
        x_ = ((mm - mm[0]) / (mm[-1] - mm[0])).round(4).tolist()
        loading.append({'span': frac, 'chord': x_, 'suction_pa': p_rel[i_le:i_te, 0, k].round(1).tolist(),
                        'pressure_pa': p_rel[i_le:i_te, -1, k].round(1).tolist()})
    # 3D: blade surface (j = 0 grid points) with adjacent-cell pressure; hub/shroud meridional lines.
    bl = pts[i_le:i_te + 1, 0, :, :]
    bp = p_rel[i_le:i_te, 0, :]
    surface = {'blade_points': bl.round(4).tolist(), 'blade_p_pa': bp.round(1).tolist(),
               'crown_rz': np.stack([np.hypot(pts[:, 0, 0, 0], pts[:, 0, 0, 1]), pts[:, 0, 0, 2]], 1).round(4).tolist(),
               'band_rz': np.stack([np.hypot(pts[:, 0, -1, 0], pts[:, 0, -1, 1]), pts[:, 0, -1, 2]], 1).round(4).tolist(),
               'blades': setup['blades']}
    out = {'units': {'p_pa': 'Pa, static pressure relative to the outlet-plane mean (elevation included)',
                     'c_m_s': 'absolute velocity magnitude', 'w_m_s': 'relative (runner frame) velocity magnitude',
                     'm': 'meridional length from the domain inlet (m)', 'rtheta': 'arc length r*theta (m)'},
           'provenance': 'CFD solved (OpenFOAM simpleFoam, MRF single passage); periodic solution replicated for display',
           'i_le': i_le, 'i_te': i_te, 'planes': planes, 'meridional': meridional, 'loading': loading, 'surface': surface}
    (case / 'hydroflow/fields.json').write_text(json.dumps(out))
