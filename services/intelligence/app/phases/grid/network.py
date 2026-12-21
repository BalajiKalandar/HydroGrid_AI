"""Phase 3: consumer load profiles and a labelled simplified active-power balance.

SOLVER = simplified_active_power_balance_fallback. This is not an AC load flow (pandapower is not
installed); voltages and reactive power are not computed. Loading uses the power-factor target.
"""
import math

SOLVER = 'simplified_active_power_balance_fallback'
CONSUMER_CATEGORIES = ('residential', 'commercial', 'industrial', 'agricultural')
NUMERICAL_NOISE_W = 1e-6


def _shape(hour, peak_hour, exponent):
    return ((1 + math.cos(2 * math.pi * (hour - peak_hour) / 24)) / 2) ** exponent


def profile_w(category, hour_ist, peak_hour):
    """Daily raised-cosine profile sampled at hourly interval midpoints (IST = UTC + 5.5 h, so midpoints
    fall on whole IST hours): exact daily mean = average_w, maximum = peak_w, never negative."""
    average, peak = category['average_w'], category['peak_w']
    if peak <= average:
        return average
    hours = range(24)
    for exponent in range(1, 13):
        mean = sum(_shape(h, peak_hour, exponent) for h in hours) / 24
        base = (average - peak * mean) / (1 - mean)
        if base >= 0:
            return base + (peak - base) * _shape(hour_ist, peak_hour, exponent)
    raise ValueError('Demand profile cannot be represented without negative load')


def balance(*, solar_w, hydro_w, loads_w, shed_order, import_limit_w, export_limit_w, loss_fraction,
            consumer_capacity_w):
    """Allocate generation, import/export, curtailment and explicit unserved load.

    gen_used + import = served_load + export + losses, losses = loss_fraction * (gen_used + import).
    Never imports and exports simultaneously. Consumer load above distribution transformer capacity
    is shed first; then any energy shortfall is shed in shed_order (return pump first).
    """
    served = dict(loads_w)
    unserved = {k: 0.0 for k in loads_w}

    def shed(amount, categories):
        for k in categories:
            if amount <= 0:
                break
            available = served.get(k, 0.0)
            # Snap to exact zero when a category is fully shed (no floating-point residue counted as served).
            take = available if amount >= available * (1 - 1e-12) else amount
            served[k] = 0.0 if take == available else available - take
            unserved[k] += take
            amount -= take
        return amount

    consumer_total = sum(served[k] for k in CONSUMER_CATEGORIES if k in served)
    overload = max(0.0, consumer_total - consumer_capacity_w)
    shed(overload, [k for k in shed_order if k in CONSUMER_CATEGORIES])
    transformer_unserved = overload

    keep = 1 - loss_fraction
    gen = solar_w + hydro_w
    load = sum(served.values())
    imported = exported = curtailed_solar = curtailed_hydro = 0.0
    if gen * keep >= load:
        exported = min(export_limit_w, gen * keep - load)
        used = (load + exported) / keep
        curtailed = gen - used
        curtailed_solar = min(curtailed, solar_w)
        curtailed_hydro = curtailed - curtailed_solar
    else:
        needed = load / keep - gen
        imported = min(import_limit_w, needed)
        shortfall = load - (gen + imported) * keep
        # When import exactly covers the deficit, round-off leaves ~1e-9 W; that is not unserved load.
        # The step's electricity residual (tolerance 0.01 W) still accounts for it explicitly.
        remainder = shed(shortfall, shed_order) if shortfall > NUMERICAL_NOISE_W else 0.0
        if remainder > 1e-6:
            raise ValueError('Load shedding exhausted without closing the balance')
        used = gen
    served_total = sum(served.values())
    losses = loss_fraction * (used + imported)
    residual = used + imported - served_total - exported - losses
    return {'solver': SOLVER, 'generation_used_w': used, 'import_w': imported, 'export_w': exported,
            'losses_w': losses, 'curtailed_solar_w': curtailed_solar, 'curtailed_hydro_w': curtailed_hydro,
            'served_w': served, 'unserved_w': unserved, 'transformer_unserved_w': transformer_unserved,
            'residual_w': residual}
