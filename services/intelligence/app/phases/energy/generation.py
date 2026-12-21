"""Phase 2: hydro and floating-PV physics. Power is capped by reducing flow, never by clipping energy."""
import math
import pvlib


def solve_increasing(f, target, lo, hi, tolerance=1e-9, iterations=200):
    """Largest x in [lo, hi] with f(x) <= target for increasing f (bounded bisection)."""
    if f(hi) <= target:
        return hi
    if f(lo) > target:
        return lo
    for _ in range(iterations):
        mid = (lo + hi) / 2
        if f(mid) <= target:
            lo = mid
        else:
            hi = mid
        if hi - lo < tolerance:
            break
    return lo


def penstock_loss_m(total_flow_m3_s, h):
    """Quadratic (Darcy-Weisbach form) loss calibrated to loss_reference_m at loss_reference_flow (provisional)."""
    return h['loss_reference_m'] * (total_flow_m3_s / h['loss_reference_flow_m3_s']) ** 2


def hydro_unit_power_w(unit_flow, units, gross_head_m, h, rho, g):
    net = gross_head_m - penstock_loss_m(unit_flow * units, h)
    if net <= 0:
        return 0.0
    return rho * g * unit_flow * net * h['turbine_efficiency'] * h['generator_efficiency']


def hydro_dispatch(target_w, gross_head_m, available_units, max_volume_m3, dt_s, h, rho, g):
    """Lowest-flow operating point meeting target_w where feasible (target may be inf for maximum output).

    Units share the penstock equally. Each unit runs within [min, max] flow, its power rating and the
    provisional net-head envelope. Returns zero output with reasons when no point is feasible.
    """
    off = {'flow_m3_s': 0.0, 'unit_flow_m3_s': 0.0, 'power_w': 0.0, 'units_running': [], 'net_head_m': None, 'reasons': []}
    if target_w <= 0:
        return off
    if not available_units:
        return {**off, 'reasons': ['no_turbine_available']}
    qmin, qmax, rated = h['min_flow_m3_s_per_unit'], h['max_flow_m3_s_per_unit'], h['rated_power_w_per_unit']
    best = None
    reasons = []
    for n in range(1, len(available_units) + 1):
        unit_power = lambda q, n=n: hydro_unit_power_w(q, n, gross_head_m, h, rho, g)
        qcap = solve_increasing(unit_power, rated, qmin, qmax)
        volume_cap = max_volume_m3 / dt_s / n
        if volume_cap < qmin:
            reasons.append(f'insufficient_upper_volume_for_{n}_unit_min_flow')
            break
        qcap = min(qcap, volume_cap)
        net_at_min = gross_head_m - penstock_loss_m(qmin * n, h)
        if net_at_min < h['min_operating_head_m'] or net_at_min > h['max_operating_head_m']:
            reasons.append('net_head_outside_turbine_envelope')
            break
        # Higher flow lowers net head; keep the operating point inside the envelope.
        head_cap = solve_increasing(lambda q: -(gross_head_m - penstock_loss_m(q * n, h)), -h['min_operating_head_m'], qmin, qcap)
        qcap = min(qcap, head_cap)
        best = (n, qcap)
        if n * unit_power(qcap) >= target_w:
            break
    if best is None:
        return {**off, 'reasons': reasons}
    n, qcap = best
    unit_power = lambda q: hydro_unit_power_w(q, n, gross_head_m, h, rho, g)
    q = qmin if n * unit_power(qmin) >= target_w else solve_increasing(unit_power, target_w / n, qmin, qcap)
    if math.isinf(target_w):
        q = qcap
    power = n * unit_power(q)
    if power < target_w and not math.isinf(target_w):
        reasons.append('hydro_capacity_limited')
    return {'flow_m3_s': q * n, 'unit_flow_m3_s': q, 'power_w': power, 'units_running': list(available_units[:n]),
            'net_head_m': gross_head_m - penstock_loss_m(q * n, h), 'reasons': reasons}


def solar_output(poa_w_m2, temp_air_c, wind_m_s, s, available_blocks, nonthermal_loss_fraction):
    """Per-block DC from STC rating, POA and Faiman cell temperature; inverter efficiency then AC clipping."""
    if poa_w_m2 <= 0 or available_blocks <= 0:
        return {'dc_w': 0.0, 'ac_w': 0.0, 'clipped_w': 0.0, 'cell_temperature_c': float(temp_air_c)}
    cell = float(pvlib.temperature.faiman(poa_w_m2, temp_air_c, wind_m_s))
    block_dc = s['dc_capacity_w'] / s['block_count']
    dc = max(0.0, block_dc * poa_w_m2 / 1000 * (1 + s['temperature_coefficient_per_c'] * (cell - 25)))
    dc *= 1 - nonthermal_loss_fraction
    inverted = dc * s['inverter_efficiency']
    ac = min(inverted, s['ac_capacity_w'] / s['block_count'])
    return {'dc_w': dc * available_blocks, 'ac_w': ac * available_blocks,
            'clipped_w': (inverted - ac) * available_blocks, 'cell_temperature_c': cell}
