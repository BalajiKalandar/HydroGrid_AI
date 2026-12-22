"""Phase 4 (DR-001): distribution and irrigation pumping power from flow, dynamic lift and efficiency.

Authoritative engine calculation, deterministic and closed-form (no WNTR dependency). Each transmission
main in data/synthetic/config/water_network.json is a radial pipe from a source to one destination, so
the lift a pump must add is

    lift = max(0, z_destination + required_residual + h_f(Q) - H_source)

with H_source the lower-reservoir stage at the start of the step (dynamic) or a fixed clearwell level,
and h_f the Hazen-Williams friction loss used by EPANET/WNTR. Power = rho*g*Q*lift / efficiency.
WNTR (hydraulics.py) remains an independent verification of the same quantities.

Categories (separate electrical loads, DR-001):
- water_distribution_pumping: raw water to treatment and treated water to the service tanks
  (municipal and industrial chains);
- irrigation_pumping: raw water to the agricultural zones.
Return pumping (lower to upper reservoir) is separate (network.pump_dispatch). Treatment and auxiliaries
remain in the `water_infrastructure` category, which no longer contains pumping.

E1 (power availability): delivered water that needs pumping is limited to what the served electrical
power can lift in the same step, in water priority order. A destination whose lift is zero is gravity
supplied and needs no power. Service-tank storage is not credited (tank levels are not simulated), so
pumped supply stops when its pumping power is unavailable.
"""
from ..energy.generation import solve_increasing
from .hydraulics import NetworkConfig

CATEGORY = {'municipal_withdrawal': 'water_distribution_pumping', 'industrial_withdrawal': 'water_distribution_pumping',
            'municipal_treated': 'water_distribution_pumping', 'industrial_treated': 'water_distribution_pumping',
            'agricultural_withdrawal': 'irrigation_pumping'}
SERVICE = {'municipal_withdrawal': 'municipal', 'municipal_treated': 'municipal', 'industrial_withdrawal': 'industrial',
           'industrial_treated': 'industrial', 'agricultural_withdrawal': 'agricultural'}
LOADS = ('water_distribution_pumping', 'irrigation_pumping')
# Order in which water categories receive limited pumping power (spec 04 priorities P1, P2, P3).
PRIORITY = {'water_distribution_pumping': ('municipal', 'industrial'), 'irrigation_pumping': ('agricultural',)}


def friction_loss_m(q, length, diameter, c):
    """SI Hazen-Williams head loss (EPANET/WNTR form)."""
    return 10.667 * length * abs(q) ** 1.852 / (c ** 1.852 * diameter ** 4.871) if q else 0.0


def flows_m3_s(volumes, dt_s):
    """Volumes per water category (from network.service) to mean flows per transmission flow key."""
    return {'municipal_withdrawal': volumes['municipal']['withdrawal_m3'] / dt_s,
            'industrial_withdrawal': volumes['industrial']['withdrawal_m3'] / dt_s,
            'agricultural_withdrawal': volumes['agricultural']['withdrawal_m3'] / dt_s,
            'municipal_treated': volumes['municipal']['conveyed_m3'] / dt_s,
            'industrial_treated': volumes['industrial']['conveyed_m3'] / dt_s}


class PumpingModel:
    def __init__(self, network_config, efficiency, rho, g):
        cfg = NetworkConfig.model_validate(network_config)
        self.sources = cfg.transmission.sources
        self.destinations = {k: v for k, v in cfg.transmission.destinations.items() if v.flow in CATEGORY}
        if set(cfg.transmission.destinations) != set(self.destinations):
            raise ValueError('Every transmission destination must map to a pumping category')
        self.efficiency, self.rho, self.g = efficiency, rho, g

    def _source_head(self, name, lower_stage_m):
        s = self.sources[name]
        return lower_stage_m if s.head == 'lower_reservoir_stage' else s.head_m

    def stages(self, flows, lower_stage_m):
        """Per-destination flow, friction, lift and power for the given flows."""
        out = {}
        for name, d in self.destinations.items():
            q = flows[d.flow] * d.share
            hf = friction_loss_m(q, d.length_m, d.diameter_m, d.hazen_williams_c)
            lift = max(0.0, d.elevation_m + d.required_residual_m + hf - self._source_head(d.source, lower_stage_m)) if q > 0 else 0.0
            out[name] = {'category': CATEGORY[d.flow], 'service': SERVICE[d.flow], 'flow_m3_s': q, 'friction_m': hf,
                         'lift_m': lift, 'power_w': self.rho * self.g * q * lift / self.efficiency}
        return out

    @staticmethod
    def totals(stages):
        return {cat: sum(s['power_w'] for s in stages.values() if s['category'] == cat) for cat in LOADS}

    def service_power_w(self, service, volumes, dt_s, lower_stage_m):
        """Pumping power attributable to one water category (municipal, industrial or agricultural)."""
        st = self.stages(flows_m3_s(volumes, dt_s), lower_stage_m)
        return sum(s['power_w'] for s in st.values() if s['service'] == service)

    def limit_to_power(self, reqs, fractions, served_w, dt_s, lower_stage_m, service_fn):
        """E1: largest service fractions (water priority order) whose pumping fits the served power.

        reqs/fractions: requirements and water-availability fractions from network.allocate_supply.
        served_w: served electrical power per pumping category. service_fn(req, fraction) -> volumes.
        Returns ({category: fraction}, {pumping category: power used}).
        """
        by_cat = {r['category']: r for r in reqs}
        out = dict(fractions)
        used = {}
        for load, services in PRIORITY.items():
            budget = served_w[load]
            spent = 0.0
            for svc in services:
                req, f0 = by_cat[svc], fractions[svc]

                def power(x, req=req, f0=f0, svc=svc):
                    vols = {k: service_fn(by_cat[k], out[k]) for k in ('municipal', 'industrial', 'agricultural')}
                    vols[svc] = service_fn(req, f0 * x)
                    return self.service_power_w(svc, vols, dt_s, lower_stage_m)
                full = power(1.0)
                if full <= budget - spent:
                    spent += full
                    continue
                x = solve_increasing(power, budget - spent, 0.0, 1.0, tolerance=1e-12)
                out[svc] = f0 * x
                spent += power(x)
            used[load] = spent
        return out, used

