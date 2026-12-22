"""Phase 4 service-tank storage credit (DR-002, provisional).

Treated water is pumped to the service tanks; consumers are fed from the tanks by gravity. Each water service
(municipal: SRV001-004, industrial: SRV005) is one aggregate tank with the registry capacity. The tanks sit
downstream of the lower-reservoir withdrawal, so they are outside the reservoir system balance; the supply
ledger carries their storage change:

    withdrawal = delivered + distribution loss + leakage + treatment reject + refill - release

Operating rule (provisional, not designed): pumping power serves the hour's demand first (E1 priority order);
if the served power cannot lift the full demand, the tank releases the missing treated volume down to a
reserve kept for emergencies; leftover pumping power refills the tank towards its target level, limited by
treatment capacity and water above minimum storage. Tank releases need no pumping power (gravity to zones).
Water quality, tank turnover and per-tank levels are not modelled.
"""
from pydantic import BaseModel, ConfigDict

from ..energy.generation import solve_increasing

SERVICES = ('municipal', 'industrial')


class _Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)


class TankGroup(_Strict):
    tanks: list[str]
    capacity_m3: float
    initial_fraction: float
    target_fraction: float
    reserve_fraction: float
    note: str = ''


class ServiceStorage(_Strict):
    status: str
    note: str = ''
    municipal: TankGroup
    industrial: TankGroup


def group(cfg, svc):
    return cfg['municipal'] if svc == 'municipal' else cfg['industrial']


def initial_levels(cfg):
    return {svc: group(cfg, svc)['capacity_m3'] * group(cfg, svc)['initial_fraction'] for svc in SERVICES}


def refill_requests(cfg, levels, reqs_by_cat, demand, water_available_m3):
    """Treated (conveyed) volume per service to bring each tank to its target, within treatment headroom and
    the raw water still available above minimum storage after the hour's demand (municipal first)."""
    out, water = {}, max(0.0, water_available_m3)
    for svc in SERVICES:
        g, req = group(cfg, svc), reqs_by_cat[svc]
        need = max(0.0, g['capacity_m3'] * g['target_fraction'] - levels[svc])
        headroom = max(0.0, req['treatment_capacity_m3'] - demand[svc]['conveyed_m3'])
        r = min(need, headroom, water * req['recovery'])
        out[svc] = r
        water -= r / req['recovery'] if req['recovery'] else 0.0
    return out


def with_refill(supply, refill, reqs_by_cat):
    """Add refill volumes to the pumped (conveyed) and withdrawn volumes; deliveries are unchanged."""
    out = {k: dict(v) for k, v in supply.items()}
    for svc, r in refill.items():
        w = r / reqs_by_cat[svc]['recovery']
        s = out[svc]
        s['conveyed_m3'] += r
        s['withdrawal_m3'] += w
        s['treatment_reject_m3'] += w - r
        s['tank_refill_m3'] = s.get('tank_refill_m3', 0.0) + r
    return out


def release(req, pumped, demand, available_m3, service_fn, finish_fn, f_pumped, f_water):
    """Serve the conveyed gap between full demand and pumped water from the tank (no pumping power).

    Returns (supply entry, released m3). Withdrawal and reject stay those of the pumped water."""
    gap = demand['conveyed_m3'] - pumped['conveyed_m3']
    s = min(gap, max(0.0, available_m3))
    if s <= 1e-9:
        return pumped, 0.0
    target = pumped['conveyed_m3'] + s
    if s >= gap - 1e-9:
        f = f_water
    else:
        f = solve_increasing(lambda x: service_fn(req, x)['conveyed_m3'], target, f_pumped, f_water, tolerance=1e-12)
    total = service_fn(req, f)
    entry = finish_fn(req, {**total, 'withdrawal_m3': pumped['withdrawal_m3'], 'treatment_reject_m3': pumped['treatment_reject_m3'],
                            'conveyed_m3': pumped['conveyed_m3']})
    entry['tank_release_m3'] = total['conveyed_m3'] - pumped['conveyed_m3']
    return entry, entry['tank_release_m3']
