"""
C6/C7 constrained operating-point optimisation on the validated surrogate (advisory only; nothing is actuated).

Physics of the feasible set: at a given available runner head H_site the operating points are the curve
H(Q, opening) = H_site; we parametrise by opening and solve Q by bisection on the surrogate head.
Constraints: registry flow envelope, rated electrical power, surrogate support (OOD rejected), and the
pressure-based cavitation screen on the lower 90 % confidence bound (margin - 1.645 sd > 0).
Baseline (same head, same objective): the discharge the existing HydroGrid engine would dispatch under its
constant-efficiency assumption (eta_t 0.90, eta_g 0.96), evaluated with the SAME surrogate - so the comparison
isolates the operating-point choice, not a change of model.
"""
from __future__ import annotations

import itertools
import math

import numpy as np

from .dataset import ENVELOPE
from .geometry import G, RHO, Duty
from .surrogate import Model

ENGINE_ETA_T, ETA_G = 0.90, 0.96
RATED_E_W = Duty().rated_electrical_w
OBJECTIVES = ('max_power', 'max_efficiency', 'min_water_for_power', 'balanced')


def head_line(model: Model, head_m: float, n: int = 141) -> list[dict]:
    """Feasible-head curve: for each opening, the flow at which the predicted runner head equals head_m."""
    out = []
    qs = np.linspace(*ENVELOPE['flow_m3_s'], 181)
    for o in np.linspace(*ENVELOPE['opening'], n):
        H = model.predict(np.column_stack([qs, np.full_like(qs, o)]))['runner_head_m'][0]
        d = H - head_m
        idx = np.flatnonzero(np.sign(d[:-1]) != np.sign(d[1:]))
        if not len(idx):
            continue
        i = idx[0]
        q = float(qs[i] - d[i] * (qs[i + 1] - qs[i]) / (d[i + 1] - d[i]))
        ev = model.evaluate(np.array([[q, o]]))[0]
        ev['electrical_power_w'] = ev['shaft_power_w'] * ETA_G
        ev['cavitation_lcb_pa'] = ev['cavitation_margin_pa'] - 1.6448536 * ev['cavitation_margin_sd']
        ev['feasible'] = bool(not ev['out_of_distribution'] and ev['electrical_power_w'] <= RATED_E_W
                              and ev['cavitation_lcb_pa'] > 0 and ev['runner_efficiency'] < 1)
        ev['infeasible_reasons'] = [r for r, bad in (('out_of_distribution', ev['out_of_distribution']),
                                                      ('above_rated_power', ev['electrical_power_w'] > RATED_E_W),
                                                      ('cavitation_screen', ev['cavitation_lcb_pa'] <= 0)) if bad]
        out.append(ev)
    return out


def _at_flow(line: list[dict], q: float) -> dict | None:
    pts = sorted(line, key=lambda e: e['flow_m3_s'])
    if not pts or q < pts[0]['flow_m3_s'] or q > pts[-1]['flow_m3_s']:
        return None
    return min(pts, key=lambda e: abs(e['flow_m3_s'] - q))


def optimise(model: Model, head_m: float, objective: str, power_target_w: float | None = None,
             weights: tuple[float, float] = (0.5, 0.5)) -> dict:
    if objective not in OBJECTIVES:
        raise ValueError(f'objective must be one of {OBJECTIVES}')
    line = head_line(model, head_m)
    feas = [e for e in line if e['feasible']]
    # Engine baseline discharge for the same objective (constant-efficiency dispatch).
    q_rated = min(ENVELOPE['flow_m3_s'][1], RATED_E_W / (RHO * G * head_m * ENGINE_ETA_T * ETA_G))
    if objective == 'min_water_for_power':
        if not power_target_w:
            raise ValueError('power_target_w is required for min_water_for_power')
        q_base = power_target_w / (RHO * G * head_m * ENGINE_ETA_T * ETA_G)
        feas = [e for e in feas if e['electrical_power_w'] >= power_target_w]
        pick = min(feas, key=lambda e: e['flow_m3_s']) if feas else None
    else:
        q_base = q_rated
        if objective == 'max_power':
            pick = max(feas, key=lambda e: e['electrical_power_w']) if feas else None
        elif objective == 'max_efficiency':
            pick = max(feas, key=lambda e: e['runner_efficiency']) if feas else None
        else:
            w1, w2 = weights
            pick = max(feas, key=lambda e: w1 * e['electrical_power_w'] / RATED_E_W + w2 * e['runner_efficiency']) if feas else None
    base = _at_flow(line, q_base)
    result = {'objective': objective, 'head_m': head_m, 'power_target_w': power_target_w,
              'weights': {'power_over_rated': weights[0], 'runner_efficiency': weights[1]} if objective == 'balanced' else None,
              'feasible_points': len(feas), 'line_points': len(line), 'candidate': pick, 'baseline': base,
              'baseline_definition': f'engine constant-efficiency dispatch Q = {q_base:.3f} m3/s at this head, evaluated with the same surrogate',
              'status': 'no feasible solution' if pick is None else 'candidate (surrogate predicted, not yet CFD verified)'}
    if pick and base:
        dP = pick['electrical_power_w'] - base['electrical_power_w']
        dQ = pick['flow_m3_s'] - base['flow_m3_s']
        result['delta'] = {'electrical_power_kw': dP / 1e3, 'runner_efficiency_pp': (pick['runner_efficiency'] - base['runner_efficiency']) * 100,
                           'flow_m3_s': dQ,
                           'water_per_mwh_m3': (pick['flow_m3_s'] / pick['electrical_power_w'] - base['flow_m3_s'] / base['electrical_power_w']) * 3.6e9,
                           'uncertainty_power_kw_1sd': math.hypot(pick['shaft_power_sd'], base['shaft_power_sd']) * ETA_G / 1e3,
                           'note': 'positive power with more water is not an efficiency gain; compare water per MWh'}
    return result


def allocate(model: Model, gross_head_m: float, units_available: int, objective: str, total_flow_m3_s: float | None = None,
             power_target_w: float | None = None, loss_ref_m: float = 2.0, loss_ref_flow: float = 30.0, grid: int = 37) -> dict:
    """Multi-unit steady-state allocation with the engine's shared penstock loss h = loss_ref (Q_tot/Q_ref)^2.
    Units are identical (same surrogate); each running unit must sit inside the envelope. Start-up, ramp and
    minimum up/down times are not modelled (steady-state recommendation)."""
    qmin, qmax = ENVELOPE['flow_m3_s']
    lines: dict[float, list[dict]] = {}

    def unit(q: float, head: float) -> dict | None:
        key = round(head, 1)                         # head lines cached at 0.1 m resolution
        if key not in lines:
            lines[key] = head_line(model, key, 71)
        return _at_flow(lines[key], q)

    options = []
    qs = np.linspace(qmin, qmax, grid)
    for n in range(1, units_available + 1):
        for combo in itertools.combinations_with_replacement(qs, n):
            qt = float(sum(combo))
            if total_flow_m3_s is not None and qt > total_flow_m3_s + 1e-9:
                continue
            head = gross_head_m - loss_ref_m * (qt / loss_ref_flow) ** 2
            us = [unit(q, head) for q in combo]
            if any(u is None or not u['feasible'] for u in us):
                continue
            P = sum(u['electrical_power_w'] for u in us)
            if power_target_w and P < power_target_w:
                continue
            options.append({'units_running': n, 'unit_flows_m3_s': [round(float(q), 3) for q in combo], 'total_flow_m3_s': qt,
                            'net_head_m': head, 'electrical_power_w': P, 'units': us})
    if not options:
        return {'status': 'no feasible allocation', 'objective': objective}
    if objective == 'max_power':
        best = max(options, key=lambda o: o['electrical_power_w'])
    else:  # min water for the power target (or for the best power if no target)
        best = min(options, key=lambda o: (o['total_flow_m3_s'], -o['electrical_power_w']))
    # Equal-split baseline with the same unit count and total flow.
    n, qt = best['units_running'], best['total_flow_m3_s']
    eq = [o for o in options if o['units_running'] == n and abs(o['total_flow_m3_s'] - qt) < (qmax - qmin) / (grid - 1) * n * 0.51
          and max(o['unit_flows_m3_s']) - min(o['unit_flows_m3_s']) < 1e-6]
    return {'status': 'candidate (surrogate predicted, steady state)', 'objective': objective, 'best': _strip(best),
            'equal_split_same_units': _strip(eq[0]) if eq else None,
            'by_unit_count': {k: _strip(max((o for o in options if o['units_running'] == k), key=lambda o: o['electrical_power_w'] / max(o['total_flow_m3_s'], 1e-9), default=None))
                              for k in range(1, units_available + 1)},
            'assumptions': ['identical units (one surrogate)', f'shared penstock loss {loss_ref_m} m at {loss_ref_flow} m3/s (engine model)',
                            'no start-up / ramp / minimum up-down constraints', 'generator efficiency 0.96 (registry)']}


def _strip(o: dict | None) -> dict | None:
    if not o:
        return None
    return {**{k: v for k, v in o.items() if k != 'units'},
            'unit_runner_efficiency': [round(u['runner_efficiency'], 4) for u in o['units']],
            'unit_openings': [round(u['opening'], 3) for u in o['units']]}
