"""Phase 4: lower-reservoir supply, treatment/distribution losses, wastewater ledger and return pumps.

SOLVER = simplified_mass_balance_fallback. This is not a WNTR/EPANET pressure solution; pressures
and service tanks are not simulated. Every withdrawn m3 has an explicit destination. Distribution and
irrigation pumping power is computed in pumping.py from the dynamic lift (DR-001).
"""
import math
from ..energy.generation import solve_increasing

SOLVER = 'simplified_mass_balance_fallback'


def requirements(w, dt_s, leak_m3_s=0.0):
    """Hourly targets in priority order (0 environment, 1 municipal, 2 industrial, 3 irrigation)."""
    day = dt_s / 86400
    rec = w['treatment_recovery_fraction']
    out = []
    out.append({'category': 'environment', 'priority': 0, 'target_delivery_m3': w['environmental_flow_m3_s'] * dt_s,
                'treated_output_m3': 0.0, 'treatment_capacity_m3': math.inf, 'distribution_efficiency': 1.0,
                'leak_m3': 0.0, 'recovery': 1.0})
    for name, priority, delivered, eff, cap, leak in [
            ('municipal', 1, w['municipal_delivered_m3_day'] * day, w['municipal_distribution_efficiency'],
             w['municipal_treatment_output_m3_day'] * day, leak_m3_s * dt_s),
            ('industrial', 2, w['industrial_delivered_m3_day'] * day, w['industrial_distribution_efficiency'],
             w['industrial_treatment_output_m3_day'] * day, 0.0)]:
        out.append({'category': name, 'priority': priority, 'target_delivery_m3': delivered,
                    'treatment_capacity_m3': cap, 'distribution_efficiency': eff, 'leak_m3': leak, 'recovery': rec})
    out.append({'category': 'agricultural', 'priority': 3,
                'target_delivery_m3': w['agricultural_delivered_m3_year'] * dt_s / (365 * 86400),
                'treatment_capacity_m3': math.inf, 'distribution_efficiency': w['irrigation_efficiency'],
                'leak_m3': 0.0, 'recovery': 1.0})
    return out


def service(req, fraction):
    """Volumes for serving `fraction` of the target, capped by treatment output capacity."""
    eff, rec = req['distribution_efficiency'], req['recovery']
    delivered = req['target_delivery_m3'] * fraction
    leak = req['leak_m3'] * fraction
    treated = delivered / eff + leak
    if treated > req['treatment_capacity_m3']:
        treated = req['treatment_capacity_m3']
        delivered = max(0.0, (treated - leak) * eff)
    withdrawal = treated / rec
    return {'delivered_m3': delivered, 'withdrawal_m3': withdrawal, 'treatment_reject_m3': withdrawal - treated,
            'distribution_loss_m3': treated - delivered - leak, 'leakage_m3': leak, 'conveyed_m3': treated}


def allocate_supply(available_m3, reqs, essential_only):
    """Serve in priority order from water above minimum storage. Shortfalls are explicit, never clamped silently.

    Returns (supply by category, service fraction by category)."""
    remaining = max(0.0, available_m3)
    result, fractions = {}, {}
    for req in reqs:
        full = service(req, 1.0)
        if essential_only and req['priority'] >= 3:
            fraction = 0.0
        elif full['withdrawal_m3'] <= remaining:
            fraction = 1.0
        else:
            fraction = remaining / full['withdrawal_m3'] if full['withdrawal_m3'] > 0 else 0.0
        served = service(req, fraction)
        remaining -= served['withdrawal_m3']
        result[req['category']] = finish(req, served)
        fractions[req['category']] = fraction
    return result, fractions


def finish(req, served):
    """Attach target and explicit shortfall to a service result."""
    served['target_delivery_m3'] = req['target_delivery_m3']
    served['shortfall_m3'] = req['target_delivery_m3'] - served['delivered_m3']
    return served


def wastewater(supply, w, dt_s):
    """Simplified same-step wastewater ledger; reuse disabled until quality evidence exists."""
    day = dt_s / 86400
    out = {}
    for name, cap in [('municipal', w['stp_input_capacity_m3_day'] * day), ('industrial', w['etp_input_capacity_m3_day'] * day)]:
        generated = supply[name]['delivered_m3'] * w['wastewater_generation_fraction']
        treated = min(generated, cap)
        recovered = treated * w['wastewater_recovery_fraction']
        out[name] = {'generated_m3': generated, 'treated_m3': treated, 'untreated_bypass_m3': generated - treated,
                     'recovered_discharged_m3': recovered, 'sludge_m3': treated - recovered, 'reused_m3': 0.0}
    return out


def pump_head_m(total_flow_m3_s, gross_head_m, p):
    return gross_head_m + p['loss_reference_m'] * (total_flow_m3_s / p['loss_reference_flow_m3_s']) ** 2


def pump_power_w(total_flow_m3_s, gross_head_m, p, rho, g):
    eta = p['pump_efficiency'] * p['motor_efficiency'] * p['drive_efficiency']
    return rho * g * total_flow_m3_s * pump_head_m(total_flow_m3_s, gross_head_m, p) / eta


def pump_dispatch(power_limit_w, gross_head_m, available_units, max_volume_m3, dt_s, p, rho, g):
    """Highest flow within the power limit, unit ratings, volume and head envelope (VFD, units share pipeline)."""
    off = {'flow_m3_s': 0.0, 'power_w': 0.0, 'head_m': None, 'units_running': [], 'reasons': []}
    if power_limit_w <= 0:
        return off
    if not available_units:
        return {**off, 'reasons': ['no_pump_available']}
    if max_volume_m3 <= 0:
        return {**off, 'reasons': ['no_pumpable_volume_or_upper_headroom']}
    rated = p['rated_power_w_per_unit']
    n = min(len(available_units), max(1, math.ceil(power_limit_w / rated - 1e-12)))
    qmax = min(n * p['max_flow_m3_s_per_unit'], max_volume_m3 / dt_s)
    limit = min(power_limit_w, n * rated)
    q = solve_increasing(lambda q: pump_power_w(q, gross_head_m, p, rho, g), limit, 0.0, qmax)
    head = pump_head_m(q, gross_head_m, p)
    if q <= 0:
        return off
    if not p['min_operating_head_m'] <= head <= p['max_operating_head_m']:
        return {**off, 'reasons': ['pump_head_outside_envelope']}
    reasons = []
    if q >= qmax - 1e-9 and pump_power_w(q, gross_head_m, p, rho, g) < limit - 1:
        reasons.append('pump_flow_limited_by_volume_or_unit_rating')
    return {'flow_m3_s': q, 'power_w': pump_power_w(q, gross_head_m, p, rho, g), 'head_m': head,
            'units_running': list(available_units[:n]), 'reasons': reasons}
