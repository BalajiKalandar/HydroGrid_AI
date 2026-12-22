"""Phase 4 (B3b): optional steady-state hydraulic verification of the committed water supply (WNTR).

SOLVER = WNTRSimulator on a provisional representative network (data/synthetic/config/water_network.json).
Opt-in per run (RunRequest.hydraulic_network).

Scope, stated plainly:
- The supply ledger (withdrawals, deliveries, losses, leakage, shortfalls) is the labelled simplified mass
  balance and the pumping load is the engine's closed-form lift (pumping.py). This module solves, for the
  hour's committed mean flows:
  1. Transmission (demand-driven): gravity sources (lower reservoir at its start-of-step stage, treatment
     clearwells) to treatment inlets, service-tank inlets and agricultural zones. The pump lift each
     destination needs is the shortfall below its required residual pressure; pumping power follows from
     flow, lift and the engine's distribution efficiency.
  2. Distribution (pressure-dependent demand and leakage): service tanks as fixed-head sources feeding the
     municipal zones (two pressure zones, high zone looped) and the industrial node.
- Pressure-band breaches, pressure-deficient delivery and pumping that needs more power than the electrical
  balance served are reported as violations; they do not change the committed supply. No re-dispatch.
- Since DR-001 the engine computes pumping power itself from the same lifts (pumping.py, closed form);
  this module verifies it with an independent solver (delta_vs_engine).
- Non-convergence raises HydraulicsNotConverged; a node-continuity residual above tolerance is rejected
  by the engine. There is no fallback to the simplified result.
- Steady state per hour: tank levels, transients, water quality and wastewater are not simulated.
"""
import math
from .storage import ServiceStorage
from pydantic import BaseModel, ConfigDict, Field, model_validator

SOLVER = 'wntr_steady_state_hydraulic_verification'
# WNTRSimulator is not bit-reproducible run to run (last-ulp differences, ~1e-13 m), so solver outputs are
# quantised to a fixed resolution far above that noise and far below anything physically meaningful.
HEAD_DECIMALS, FLOW_DECIMALS = 6, 12  # 1 micrometre of head; 1e-12 m3/s
PUMPING_TOLERANCE = 1e-4  # relative; WNTR's smoothed Hazen-Williams and quantised heads vs the engine's closed form


def _h(value):
    return round(float(value), HEAD_DECIMALS)


def _q(value):
    return round(float(value), FLOW_DECIMALS)
FLOWS = ('municipal_withdrawal', 'industrial_withdrawal', 'agricultural_withdrawal', 'municipal_treated',
         'industrial_treated', 'municipal_service', 'industrial_service')


class HydraulicsNotConverged(ValueError):
    pass


class _Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)


class _Solver(_Strict):
    library: str
    simulator: str
    continuity_tolerance_m3_s: float = Field(gt=0)
    pdd_required_pressure_m: float = Field(gt=0)
    pdd_minimum_pressure_m: float = Field(ge=0)
    pdd_pressure_exponent: float = Field(gt=0)


class _Pipe(_Strict):
    length_m: float = Field(gt=0)
    diameter_m: float = Field(gt=0)
    hazen_williams_c: float = Field(gt=0)


class _Source(_Strict):
    head: str
    elevation_m: float
    head_m: float | None = None
    note: str = ''

    @model_validator(mode='after')
    def head_defined(self):
        if self.head not in ('lower_reservoir_stage', 'fixed') or (self.head == 'fixed') == (self.head_m is None):
            raise ValueError('Source head must be lower_reservoir_stage, or fixed with head_m')
        return self


class _Destination(_Pipe):
    source: str
    flow: str
    share: float = Field(default=1.0, gt=0, le=1)
    elevation_m: float
    required_residual_m: float = Field(ge=0)


class _Tank(_Strict):
    elevation_m: float
    head_m: float
    note: str = ''


class _Service(_Strict):
    elevation_m: float
    flow: str
    share: float = Field(gt=0, le=1)
    pressure_band: str


class _DistPipe(_Pipe):
    id: str
    from_: str = Field(alias='from')
    to: str


class _Transmission(_Strict):
    note: str = ''
    sources: dict[str, _Source]
    destinations: dict[str, _Destination]


class _Distribution(_Strict):
    note: str = ''
    tanks: dict[str, _Tank]
    service_nodes: dict[str, _Service]
    pipes: list[_DistPipe]


class NetworkConfig(_Strict):
    schema_version: str
    dataset_version: str
    provenance: str
    status: str
    description: str
    solver: _Solver
    limits: dict[str, float]
    leak: dict[str, float]
    transmission: _Transmission
    distribution: _Distribution
    service_storage: ServiceStorage | None = None  # DR-002 (engine only; WNTR keeps fixed-head tanks)

    @model_validator(mode='after')
    def consistent(self):
        t, d = self.transmission, self.distribution
        flows = [x.flow for x in t.destinations.values()] + [x.flow for x in d.service_nodes.values()]
        if set(flows) - set(FLOWS):
            raise ValueError(f'Unknown flow keys: {sorted(set(flows) - set(FLOWS))}')
        if any(x.source not in t.sources for x in t.destinations.values()):
            raise ValueError('Transmission destination references an unknown source')
        for flow in set(flows):
            shares = [x.share for x in list(t.destinations.values()) + list(d.service_nodes.values()) if x.flow == flow]
            if abs(sum(shares) - 1) > 1e-9:
                raise ValueError(f'Shares of {flow} must sum to 1')
        for name, tank in d.tanks.items():
            inlet = t.destinations.get(f'{name}_IN')
            if inlet is None or abs(inlet.elevation_m - tank.elevation_m) > 1e-9 or \
                    abs(inlet.required_residual_m - (tank.head_m - tank.elevation_m)) > 1e-9:
                raise ValueError(f'Tank {name} inlet must exist and reach the tank operating level')
        nodes = set(d.tanks) | set(d.service_nodes)
        if any(p.from_ not in nodes or p.to not in nodes for p in d.pipes):
            raise ValueError('Distribution pipe references an unknown node')
        return self


class HydraulicNetwork:
    def __init__(self, config, water, provisional, rho, g):
        try:
            import wntr
        except ImportError as error:  # explicit, never a silent downgrade to the simplified balance
            raise RuntimeError('Hydraulic network requested but wntr is not installed (extra "hydraulics")') from error
        self.wntr = wntr
        self.version = wntr.__version__
        self.cfg = NetworkConfig.model_validate(config)
        self.water, self.rho, self.g = water, rho, g
        self.efficiency = provisional['distribution_efficiency']

    def label(self):
        return f'{SOLVER} (wntr {self.version}; network {self.cfg.dataset_version})'

    # -- model builders -------------------------------------------------------------------------
    def _base(self, demand_model):
        wn = self.wntr.network.WaterNetworkModel()
        o = wn.options
        o.time.duration = 0
        o.time.hydraulic_timestep = 3600
        o.hydraulic.demand_model = demand_model
        if demand_model == 'PDD':
            s = self.cfg.solver
            o.hydraulic.required_pressure = s.pdd_required_pressure_m
            o.hydraulic.minimum_pressure = s.pdd_minimum_pressure_m
            o.hydraulic.pressure_exponent = s.pdd_pressure_exponent
        return wn

    def _run(self, wn, stage):
        sim = self.wntr.sim.WNTRSimulator(wn)
        try:
            res = sim.run_sim(convergence_error=True)
        except Exception as error:  # WNTR raises RuntimeError subclasses on solver failure
            raise HydraulicsNotConverged(f'{stage} hydraulic solve did not converge: {error}') from error
        return res

    @staticmethod
    def _continuity(wn, res):
        """Independent node continuity from link flows: inflow - outflow - demand (incl. leak) per junction."""
        flow = res.link['flowrate'].iloc[0]
        demand = res.node['demand'].iloc[0]
        leak = res.node['leak_demand'].iloc[0] if 'leak_demand' in res.node else None
        residual = {}
        for name in wn.junction_name_list:
            net = 0.0
            for link_name in wn.get_links_for_node(name):
                link = wn.get_link(link_name)
                q = float(flow[link_name])
                net += q if link.end_node_name == name else -q
            used = float(demand[name]) + (float(leak[name]) if leak is not None and not math.isnan(leak[name]) else 0.0)
            residual[name] = net - used
        return _q(max((abs(v) for v in residual.values()), default=0.0))

    # -- per-step verification ------------------------------------------------------------------
    def solve(self, *, supply, dt_s, lower_stage_m, leaks_m3_s, engine_pumping_w, served_pumping_w):
        """supply: engine supply dict for the step; leaks_m3_s: {service node: engine leak flow}."""
        cfg, rho, g = self.cfg, self.rho, self.g
        flows = {
            'municipal_withdrawal': supply['municipal']['withdrawal_m3'] / dt_s,
            'industrial_withdrawal': supply['industrial']['withdrawal_m3'] / dt_s,
            'agricultural_withdrawal': supply['agricultural']['withdrawal_m3'] / dt_s,
            'municipal_treated': supply['municipal']['conveyed_m3'] / dt_s,
            'industrial_treated': supply['industrial']['conveyed_m3'] / dt_s,
            'municipal_service': (supply['municipal']['delivered_m3'] + supply['municipal']['distribution_loss_m3']) / dt_s,
            'industrial_service': (supply['industrial']['delivered_m3'] + supply['industrial']['distribution_loss_m3']) / dt_s,
        }
        unknown = set(leaks_m3_s) - set(cfg.distribution.service_nodes)
        if unknown:
            raise ValueError(f'Leak target not in the hydraulic network: {sorted(unknown)}')

        # 1. Transmission: demand-driven from gravity sources; pump lift = residual shortfall.
        wn = self._base('DD')
        for name, s in cfg.transmission.sources.items():
            wn.add_reservoir(name, base_head=lower_stage_m if s.head == 'lower_reservoir_stage' else s.head_m)
        requested_t = {}
        for name, d in cfg.transmission.destinations.items():
            q = flows[d.flow] * d.share
            requested_t[name] = q
            wn.add_junction(name, base_demand=q, elevation=d.elevation_m)
            wn.add_pipe(f'{d.source}-{name}', d.source, name, length=d.length_m, diameter=d.diameter_m,
                        roughness=d.hazen_williams_c)
        res_t = self._run(wn, 'Transmission')
        p_t = res_t.node['pressure'].iloc[0]
        v_t = res_t.link['velocity'].iloc[0]
        transmission, pumping = {}, 0.0
        for name, d in cfg.transmission.destinations.items():
            q = requested_t[name]
            gravity = _h(p_t[name])
            lift = max(0.0, _h(d.required_residual_m - gravity)) if q > 0 else 0.0
            power = rho * g * q * lift / self.efficiency
            pumping += power
            transmission[name] = {'flow_m3_s': q, 'gravity_pressure_m': gravity, 'required_lift_m': lift,
                                  'pumping_power_w': power, 'velocity_m_s': _h(abs(float(v_t[f'{d.source}-{name}'])))}
        continuity_t = self._continuity(wn, res_t)

        # 2. Distribution: pressure-dependent demand and leakage from fixed-head service tanks.
        wn = self._base('PDD')
        dist = cfg.distribution
        for name, t in dist.tanks.items():
            wn.add_reservoir(name, base_head=t.head_m)
        requested_d = {}
        for name, n in dist.service_nodes.items():
            requested_d[name] = flows[n.flow] * n.share
            wn.add_junction(name, base_demand=requested_d[name], elevation=n.elevation_m)
        for p in dist.pipes:
            wn.add_pipe(p.id, p.from_, p.to, length=p.length_m, diameter=p.diameter_m, roughness=p.hazen_williams_c)
        cd, p_ref = cfg.leak['discharge_coefficient'], cfg.leak['reference_pressure_m']
        for name, q_leak in leaks_m3_s.items():
            if q_leak > 0:  # orifice sized so the engine's leak flow occurs at the reference pressure
                area = q_leak / (cd * math.sqrt(2 * g * p_ref))
                wn.get_node(name).add_leak(wn, area=area, discharge_coeff=cd, start_time=0, end_time=None)
        res_d = self._run(wn, 'Distribution')
        p_d = res_d.node['pressure'].iloc[0]
        q_d = res_d.node['demand'].iloc[0]
        lk = res_d.node['leak_demand'].iloc[0]
        v_d = res_d.link['velocity'].iloc[0]
        service = {}
        for name in dist.service_nodes:
            leak = _q(lk[name]) if not math.isnan(lk[name]) else 0.0
            service[name] = {'requested_m3_s': requested_d[name], 'delivered_m3_s': _q(q_d[name]),
                             'leak_m3_s': leak, 'pressure_m': _h(p_d[name])}
        continuity_d = self._continuity(wn, res_d)

        # Constraints and comparison with the simplified ledger.
        lo, hi = self.water['pressure_min_m'], self.water['pressure_max_m']
        violations, warnings = [], []
        for name, s in service.items():
            if s['requested_m3_s'] <= 0 and s['leak_m3_s'] <= 0:
                continue
            if s['pressure_m'] < lo:
                violations.append({'element': name, 'kind': 'underpressure', 'value': s['pressure_m'], 'limit': lo})
            elif s['pressure_m'] > hi:
                violations.append({'element': name, 'kind': 'overpressure', 'value': s['pressure_m'], 'limit': hi})
            short = s['requested_m3_s'] - s['delivered_m3_s']
            if short > cfg.solver.continuity_tolerance_m3_s:
                violations.append({'element': name, 'kind': 'pressure_deficient_delivery', 'value': s['delivered_m3_s'],
                                   'limit': s['requested_m3_s']})
        # Independent E1 check: pumping the delivered flows needs no more power than the balance served.
        served = sum(served_pumping_w.values())
        if pumping > served * (1 + PUMPING_TOLERANCE) + 1.0:
            violations.append({'element': 'distribution_and_irrigation_pumping', 'kind': 'pumping_power_not_served',
                               'value': pumping, 'limit': served})
        vmax = cfg.limits['velocity_warning_m_s']
        velocities = {**{k: v['velocity_m_s'] for k, v in transmission.items()},
                      **{p.id: _h(abs(float(v_d[p.id]))) for p in dist.pipes}}
        for name, v in velocities.items():
            if v > vmax:
                warnings.append({'element': name, 'kind': 'velocity_warning', 'value': v, 'limit': vmax})

        engine_pumping = sum(engine_pumping_w.values())
        delivered_h = sum(s['delivered_m3_s'] for s in service.values()) * dt_s
        leak_h = sum(s['leak_m3_s'] for s in service.values()) * dt_s
        delivered_e = sum(supply[c]['delivered_m3'] + supply[c]['distribution_loss_m3'] for c in ('municipal', 'industrial'))
        leak_e = sum(leaks_m3_s.values()) * dt_s
        pressures = [s['pressure_m'] for s in service.values() if s['requested_m3_s'] > 0 or s['leak_m3_s'] > 0]
        delta = {'pumping_power_w': pumping - engine_pumping, 'service_delivered_m3': delivered_h - delivered_e,
                 'leakage_m3': leak_h - leak_e}
        return {
            'status': 'solved', 'solver': SOLVER, 'lower_source_head_m': lower_stage_m,
            'transmission': transmission, 'service': service,
            'pumping_power_w': pumping, 'engine_pumping_power_w': engine_pumping,
            'min_service_pressure_m': min(pressures, default=None), 'max_service_pressure_m': max(pressures, default=None),
            'max_velocity_m_s': max(velocities.values(), default=0.0),
            'violations': violations, 'warnings': warnings,
            'continuity_residual_m3_s': max(continuity_t, continuity_d),
            'delta_vs_engine': delta,
            # Deprecated pre-DR-001 names, kept so existing consumers keep working: same values as
            # engine_pumping_power_w and delta_vs_engine (the engine figure is no longer a 30 m surrogate).
            'simplified_pumping_power_w': engine_pumping, 'delta_vs_simplified': dict(delta),
        }
