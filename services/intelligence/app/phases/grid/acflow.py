"""Phase 3 (B3): optional AC load-flow verification of the committed active-power dispatch.

SOLVER = pandapower Newton-Raphson on a provisional representative network
(data/synthetic/config/electrical_network.json). Opt-in per run (RunRequest.ac_load_flow).

Scope, stated plainly:
- The dispatch ledger (import/export, losses, curtailment, shedding) is still the labelled simplified
  active-power balance. This module solves the AC network for the setpoints that balance committed,
  with the external grid at GRD001 as slack, and reports voltages, reactive power, branch loading,
  AC losses and the AC exchange at the point of connection next to the simplified values.
- Constraint breaches (voltage band, branch loading, import/export limit at the PCC) are reported as
  violations; they do not change the committed dispatch. There is no re-dispatch loop.
- Non-convergence raises AcLoadFlowNotConverged. There is no fallback to the simplified result.
- Network parameters are provisional screening assumptions, not approved or surveyed values.
"""
import math
from pydantic import BaseModel, ConfigDict, Field, model_validator

SOLVER = 'pandapower_newton_raphson_ac_verification'
LIMIT_EPS_W = 1e-3


class AcLoadFlowNotConverged(ValueError):
    pass


class _Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)


class _Solver(_Strict):
    library: str
    algorithm: str
    init: str
    tolerance_mva: float = Field(gt=0)
    max_iteration: int = Field(ge=1, le=100)
    active_residual_tolerance_w: float = Field(gt=0)
    reactive_residual_tolerance_var: float = Field(gt=0)


class _Bus(_Strict):
    id: str
    vn_kv: float = Field(gt=0)
    asset_code: str | None = None
    note: str = ''


class _Line(_Strict):
    id: str
    from_bus: str
    to_bus: str
    length_km: float = Field(gt=0)
    r_ohm_per_km: float = Field(gt=0)
    x_ohm_per_km: float = Field(gt=0)
    c_nf_per_km: float = Field(ge=0)
    max_i_ka: float = Field(gt=0)


class _Transformer(_Strict):
    id: str
    asset_code: str
    hv_bus: str
    lv_bus: str
    sn_mva: float = Field(gt=0)
    vn_hv_kv: float = Field(gt=0)
    vn_lv_kv: float = Field(gt=0)
    vk_percent: float = Field(gt=0)
    vkr_percent: float = Field(ge=0)
    pfe_kw: float = Field(ge=0)
    i0_percent: float = Field(ge=0)


class _Unit(_Strict):
    bus: str
    power_factor: float = Field(gt=0, le=1)


class _Load(_Strict):
    split: dict[str, float]
    power_factor: float = Field(gt=0, le=1)

    @model_validator(mode='after')
    def split_sums_to_one(self):
        if any(v < 0 for v in self.split.values()) or abs(sum(self.split.values()) - 1) > 1e-12:
            raise ValueError('Load split must be non-negative and sum to 1')
        return self


class NetworkConfig(_Strict):
    schema_version: str
    dataset_version: str
    provenance: str
    status: str
    description: str
    solver: _Solver
    slack: dict
    buses: list[_Bus]
    transformer_hv_terminals: list[_Bus]
    lines: list[_Line]
    transformers: list[_Transformer]
    tie_switch: dict
    generators: dict[str, _Unit]
    loads: dict[str, _Load]

    @model_validator(mode='after')
    def consistent(self):
        buses = {b.id for b in self.buses + self.transformer_hv_terminals}
        refs = [self.slack['bus'], *self.tie_switch['between']]
        refs += [x for line in self.lines for x in (line.from_bus, line.to_bus)]
        refs += [x for t in self.transformers for x in (t.hv_bus, t.lv_bus)]
        refs += [u.bus for u in self.generators.values()] + [b for ld in self.loads.values() for b in ld.split]
        missing = sorted(set(refs) - buses)
        if missing:
            raise ValueError(f'Unknown buses in electrical network: {missing}')
        if set(self.generators) != {'hydro', 'solar'}:
            raise ValueError('Generators must be exactly hydro and solar')
        return self


def _q(p_mw, pf):
    return p_mw * math.tan(math.acos(pf))


class AcNetwork:
    """Build the pandapower network once per run; solve() updates setpoints and topology per step."""

    def __init__(self, config, grid):
        try:
            import pandapower as pp
            from pandapower.powerflow import LoadflowNotConverged
        except ImportError as error:  # explicit, never a silent downgrade to the simplified balance
            raise RuntimeError('AC load flow requested but pandapower is not installed (extra "power")') from error
        self.pp, self._not_converged = pp, LoadflowNotConverged
        self.cfg = NetworkConfig.model_validate(config)
        self.version = pp.__version__
        self.grid = grid
        net = pp.create_empty_network(f_hz=float(grid['frequency_hz']), sn_mva=1.0)
        self.bus = {b.id: pp.create_bus(net, vn_kv=b.vn_kv, name=b.id) for b in self.cfg.buses + self.cfg.transformer_hv_terminals}
        self.slack = pp.create_ext_grid(net, self.bus[self.cfg.slack['bus']], vm_pu=self.cfg.slack['vm_pu'],
                                        va_degree=self.cfg.slack['va_degree'], name='GRD001')
        self.line = {ln.id: pp.create_line_from_parameters(
            net, self.bus[ln.from_bus], self.bus[ln.to_bus], length_km=ln.length_km, r_ohm_per_km=ln.r_ohm_per_km,
            x_ohm_per_km=ln.x_ohm_per_km, c_nf_per_km=ln.c_nf_per_km, max_i_ka=ln.max_i_ka, name=ln.id) for ln in self.cfg.lines}
        self.trafo = {t.id: pp.create_transformer_from_parameters(
            net, self.bus[t.hv_bus], self.bus[t.lv_bus], sn_mva=t.sn_mva, vn_hv_kv=t.vn_hv_kv, vn_lv_kv=t.vn_lv_kv,
            vk_percent=t.vk_percent, vkr_percent=t.vkr_percent, pfe_kw=t.pfe_kw, i0_percent=t.i0_percent, name=t.id)
            for t in self.cfg.transformers}
        self.trafo_by_asset = {t.asset_code: t.id for t in self.cfg.transformers}
        a, b = self.cfg.tie_switch['between']
        self.tie = pp.create_switch(net, self.bus[a], self.bus[b], et='b', closed=False, name='distribution_tie')
        self.sgen = {k: pp.create_sgen(net, self.bus[u.bus], p_mw=0.0, q_mvar=0.0, name=k) for k, u in self.cfg.generators.items()}
        self.load = {(cat, bus): pp.create_load(net, self.bus[bus], p_mw=0.0, q_mvar=0.0, name=f'{cat}@{bus}')
                     for cat, ld in self.cfg.loads.items() for bus in ld.split}
        self.net = net

    def label(self):
        return f'{SOLVER} (pandapower {self.version}; network {self.cfg.dataset_version})'

    def solve(self, *, served_w, hydro_w, solar_w, grid_outage, transformers_out, import_limit_w, export_limit_w,
              simplified_import_w, simplified_export_w, simplified_losses_w):
        pp, net, cfg = self.pp, self.net, self.cfg
        unknown = set(served_w) - set(cfg.loads)
        if unknown:
            raise ValueError(f'No AC load mapping for categories {sorted(unknown)}')
        out = {self.trafo_by_asset[code] for code in transformers_out}
        dist = [t for t in self.trafo if t != 'TRF001']
        for tid, idx in self.trafo.items():
            net.trafo.at[idx, 'in_service'] = tid not in out
        tie_closed = len([t for t in dist if t in out]) == 1
        net.switch.at[self.tie, 'closed'] = tie_closed
        consumer_buses = set(self.cfg.tie_switch['between'])
        isolated = set(consumer_buses) if all(t in out for t in dist) else set()
        if out & {'TRF001'}:
            raise ValueError('Main transformer outage is not modelled')

        total_load = sum(served_w.values())
        if grid_outage:
            # Safe shutdown, no islanding: the network is de-energised; the committed dispatch must agree.
            if hydro_w > 1e-6 or solar_w > 1e-6 or total_load > 1e-6:
                raise ValueError('Grid outage with energised setpoints; no islanded AC operation is modelled')
            return {'status': 'de_energised_grid_outage', 'solver': SOLVER, 'tie_closed': tie_closed,
                    'transformers_out_of_service': sorted(out), 'pcc_active_w': 0.0, 'pcc_reactive_var': 0.0,
                    'import_w': 0.0, 'export_w': 0.0, 'losses_w': 0.0, 'reactive_losses_var': 0.0,
                    'bus_voltage_pu': {}, 'line_loading_fraction': {}, 'transformer_loading_fraction': {},
                    'min_voltage_pu': None, 'max_voltage_pu': None, 'violations': [], 'warnings': [],
                    'residual_active_w': 0.0, 'residual_reactive_var': 0.0,
                    'delta_vs_simplified': {'losses_w': -simplified_losses_w,
                                            'pcc_active_w': -(simplified_import_w - simplified_export_w)}}

        for k, w in (('hydro', hydro_w), ('solar', solar_w)):
            p = max(0.0, w) / 1e6
            net.sgen.at[self.sgen[k], 'p_mw'] = p
            net.sgen.at[self.sgen[k], 'q_mvar'] = _q(p, cfg.generators[k].power_factor)
        for (cat, bus), idx in self.load.items():
            p = served_w.get(cat, 0.0) * cfg.loads[cat].split[bus] / 1e6
            if bus in isolated and p > 1e-12:
                raise ValueError(f'{cat} served on de-energised bus {bus}')
            net.load.at[idx, 'p_mw'] = p
            net.load.at[idx, 'q_mvar'] = _q(p, cfg.loads[cat].power_factor)
        s = cfg.solver
        try:
            pp.runpp(net, algorithm=s.algorithm, init=s.init, tolerance_mva=s.tolerance_mva,
                     max_iteration=s.max_iteration, calculate_voltage_angles=True, numba=False)
        except self._not_converged as error:
            raise AcLoadFlowNotConverged(f'AC load flow did not converge within {s.max_iteration} iterations') from error

        rb, rl, rt = net.res_bus, net.res_line, net.res_trafo
        pcc_p = float(net.res_ext_grid.at[self.slack, 'p_mw']) * 1e6
        pcc_q = float(net.res_ext_grid.at[self.slack, 'q_mvar']) * 1e6
        losses = (float(rl.pl_mw.sum()) + float(rt.pl_mw.fillna(0).sum())) * 1e6
        q_losses = (float(rl.ql_mvar.sum()) + float(rt.ql_mvar.fillna(0).sum())) * 1e6
        gen_p = float(net.res_sgen.p_mw.sum()) * 1e6
        gen_q = float(net.res_sgen.q_mvar.sum()) * 1e6
        load_p = float(net.res_load.p_mw.fillna(0).sum()) * 1e6
        load_q = float(net.res_load.q_mvar.fillna(0).sum()) * 1e6

        voltages = {name: float(rb.at[idx, 'vm_pu']) for name, idx in self.bus.items()
                    if name not in isolated and not math.isnan(rb.at[idx, 'vm_pu'])}
        lines = {name: float(rl.at[idx, 'loading_percent']) / 100 for name, idx in self.line.items()}
        trafos = {name: float(rt.at[idx, 'loading_percent']) / 100 for name, idx in self.trafo.items() if name not in out}
        g = self.grid
        violations, warnings = [], []
        for name, v in voltages.items():
            if v < g['voltage_min_pu']:
                violations.append({'element': name, 'kind': 'undervoltage', 'value': v, 'limit': g['voltage_min_pu']})
            elif v > g['voltage_max_pu']:
                violations.append({'element': name, 'kind': 'overvoltage', 'value': v, 'limit': g['voltage_max_pu']})
        for kind, table in (('line_overload', lines), ('transformer_overload', trafos)):
            for name, f in table.items():
                if f > g['loading_limit_fraction']:
                    violations.append({'element': name, 'kind': kind, 'value': f, 'limit': g['loading_limit_fraction']})
                elif f >= g['loading_warning_fraction']:
                    warnings.append({'element': name, 'kind': kind.replace('overload', 'loading_warning'), 'value': f,
                                     'limit': g['loading_warning_fraction']})
        ac_import, ac_export = max(0.0, pcc_p), max(0.0, -pcc_p)
        if ac_import > import_limit_w + LIMIT_EPS_W:
            violations.append({'element': 'GRD001', 'kind': 'import_limit', 'value': ac_import, 'limit': import_limit_w})
        if ac_export > export_limit_w + LIMIT_EPS_W:
            violations.append({'element': 'GRD001', 'kind': 'export_limit', 'value': ac_export, 'limit': export_limit_w})
        return {
            'status': 'solved', 'solver': SOLVER, 'tie_closed': tie_closed, 'transformers_out_of_service': sorted(out),
            'pcc_active_w': pcc_p, 'pcc_reactive_var': pcc_q, 'import_w': ac_import, 'export_w': ac_export,
            'losses_w': losses, 'reactive_losses_var': q_losses,
            'bus_voltage_pu': voltages, 'line_loading_fraction': lines, 'transformer_loading_fraction': trafos,
            'min_voltage_pu': min(voltages.values()), 'max_voltage_pu': max(voltages.values()),
            'violations': violations, 'warnings': warnings,
            # Independent checks from element results: injections minus withdrawals minus branch losses.
            'residual_active_w': pcc_p + gen_p - load_p - losses,
            'residual_reactive_var': pcc_q + gen_q - load_q - q_losses,
            'delta_vs_simplified': {'losses_w': losses - simplified_losses_w,
                                    'pcc_active_w': pcc_p - (simplified_import_w - simplified_export_w)},
        }
