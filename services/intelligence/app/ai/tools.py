"""The twelve structured evidence tools of spec 05. Every call returns an evidence item with a stable
evidence_id, its arguments, retrieval time, a one-line summary and the data. Tools only read validated
evidence; evaluate_setpoints runs the engine on a copy and never persists or actuates anything."""
from collections import deque
from datetime import datetime, timezone
from uuid import UUID, uuid5
from ..config import canonical_sha256
from ..simulation import run_simulation, SimulationValidationError
from .evidence import observable, observable_run, observable_step

NAMESPACE = UUID('7760d429-7d92-5ab8-b5b6-e4d56987625f')
PHYSICAL = {'hydraulic_connects', 'electrical_connects', 'mechanical_connects', 'serves', 'depends_on'}
TOOL_NAMES = ['get_system_state', 'get_asset_state', 'get_sensor_history', 'get_active_anomalies', 'analyze_inspection', 'get_forecast',
              'trace_dependencies', 'compare_dispatch_modes', 'evaluate_setpoints', 'get_constraint_violations',
              'get_water_energy_balance', 'get_operational_kpis']
# B6 cross-phase tools (central assistant only; the M6/B1 aiAssessment contract keeps the twelve above).
CROSS_PHASE_TOOLS = ['get_cross_phase_summary', 'get_pumping_energy_breakdown', 'get_outage_impact']
# C9 HydroFlow evidence (central assistant only; read-only persisted CFD / surrogate / study records).
HYDROFLOW_TOOLS = ['get_hydroflow_evidence']
RUN_WIDE = {'compare_dispatch_modes', 'evaluate_setpoints', 'get_constraint_violations', 'get_water_energy_balance', 'get_operational_kpis'}
OUTAGE = 'grid_outage_safe_shutdown_no_islanding'


class AsOfUnavailable(ValueError):
    """A run-wide tool would read data after the as-of cutoff."""


class Tools:
    def __init__(self, evidence, run_id, as_of_step=None):
        # as_of_step: evidence is limited to completed hours <= as_of_step (no future data). None keeps the
        # original retrospective behaviour and evidence IDs.
        self.evidence, self.run_id, self.as_of = evidence, run_id, as_of_step
        self.items = []
        self._run = None
        self._steps = None

    def _item(self, tool, args, data, summary):
        if self.as_of is not None:
            if tool in RUN_WIDE:
                raise AsOfUnavailable(f'{tool} reads the whole run; unavailable at an as-of cutoff')
            args = {**args, 'as_of_step': self.as_of}
        item = {'evidence_id': str(uuid5(NAMESPACE, f'evidence/{self.run_id}/{tool}/{canonical_sha256(args)}')),
                'tool': tool, 'args': args, 'retrieved_at_utc': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
                'summary': summary, 'data': data}
        self.items.append(item)
        return item

    def run(self):
        if self._run is None:
            self._run = observable_run(self.evidence.run(self.run_id))
        return self._run

    def _check_step(self, step):
        if self.as_of is not None and step is not None and step > self.as_of:
            raise AsOfUnavailable(f'hour {step + 1} is after the as-of cutoff (hour {self.as_of + 1})')

    def get_system_state(self, step):
        self._check_step(step)
        state = observable(self.evidence.state(self.run_id, step))
        r = state['reservoirs']
        return self._item('get_system_state', {'step': step}, state,
                          f"Hour {step + 1}: upper {r['upper']['storage_m3'] / 1e6:.2f} MCM, lower {r['lower']['storage_m3'] / 1e6:.2f} MCM")

    def get_asset_state(self, asset_code, step):
        self._check_step(step)
        readings = [o for o in self.evidence.observations(self.run_id, asset_code) if o['step_index'] == step]
        data = [{k: o[k] for k in ('metric_code', 'observed_value', 'unit', 'quality_flag', 'timestamp_utc')} for o in readings]
        good = [f"{d['metric_code']}={d['observed_value']:.4g} {d['unit']}" for d in data if d['observed_value'] is not None]
        return self._item('get_asset_state', {'asset_code': asset_code, 'step': step}, data,
                          f"{asset_code} readings: {', '.join(good) or 'no simulated channels'}")

    def get_sensor_history(self, asset_code, metric):
        series = [{k: o[k] for k in ('step_index', 'timestamp_utc', 'observed_value', 'quality_flag')}
                  for o in sorted(self.evidence.observations(self.run_id, asset_code, metric), key=lambda o: o['step_index'])
                  if self.as_of is None or o['step_index'] <= self.as_of]
        return self._item('get_sensor_history', {'asset_code': asset_code, 'metric': metric}, series,
                          f'{len(series)} {metric} readings for {asset_code}')

    def get_active_anomalies(self, step=None):
        self._check_step(step)
        found = [a for a in self.evidence.anomalies(self.run_id) if step is None or a['start_step'] <= step <= a['end_step']]
        if self.as_of is not None:
            # Only alarms already raised at the cutoff; an alarm still open keeps identity fields only, because its
            # end, magnitude and confidence are computed over hours after the cutoff.
            keep = ('anomaly_id', 'category', 'anomaly_type', 'phase_id', 'asset_code', 'asset_id', 'start_step', 'detected_step',
                    'onset_utc', 'detected_utc', 'method', 'provenance')
            found = [a if a['end_step'] <= self.as_of else {**{k: a[k] for k in keep if k in a}, 'open_at_as_of': True}
                     for a in found if a['detected_step'] <= self.as_of]
        return self._item('get_active_anomalies', {'step': step}, found,
                          f"{len(found)} detector alarm(s){'' if step is None else f' active in hour {step + 1}'}")

    def analyze_inspection(self, asset_code=None):
        # Analyzer output only; ground-truth annotations are never given to the assistant.
        data = [{'image_id': i['image_id'], 'asset_code': i['asset_code'], 'image_type': i['image_type'], 'timestamp_utc': i['timestamp_utc'],
                 'predicted_class': i['analysis']['predicted_class'], 'method': i['analysis']['method']}
                for i in self.evidence.inspections(asset_code)]
        defects = [d for d in data if d['predicted_class'] != 'healthy']
        return self._item('analyze_inspection', {'asset_code': asset_code}, data, f'{len(data)} image(s) analysed, {len(defects)} with a suspected defect')

    def get_forecast(self, step=None):
        step = (self.run()['duration_hours'] - 1 if self.as_of is None else self.as_of) if step is None else step
        self._check_step(step)
        if step < 23:
            return self._item('get_forecast', {'step': step}, {'available': False},
                '24 completed hours are required for the baseline forecast; insufficient history at this cutoff')
        result = self.evidence.forecast(self.run_id, step)
        # Compact evidence excludes full engineering traces and synthetic assumed event schedules.
        data = {k: result[k] for k in ('forecast_id', 'issued_at_utc', 'horizon_hours', 'model_version',
            'data_basis', 'points', 'recommendation', 'validation', 'solvers', 'limitations')}
        if result.get('schedule'):  # advisory hourly modes: the mode list and totals only, never an executable plan
            data['schedule'] = {k: result['schedule'][k] for k in ('hourly_modes', 'base_mode', 'changed_hours',
                'requires_human_approval', 'executable', 'water_shortfall_m3', 'electricity_unserved_wh', 'spill_m3', 'net_export_wh')}
        return self._item('get_forecast', {'step': step}, {'available': True, **data},
            f"24 h synthetic baseline issued {result['issued_at_utc']}; candidate mode {result['recommendation']['dispatch_mode']} requires human review")

    def trace_dependencies(self, asset_code, depth=3):
        graph = self.evidence.graph()
        by_id = {a['asset_id']: a for a in graph['assets']}
        code_to_id = {a['asset_code']: a['asset_id'] for a in graph['assets']}
        down, up = {}, {}
        for e in graph['connections']:
            if e['connection_type'] in PHYSICAL:
                down.setdefault(e['source_asset_id'], []).append(e['target_asset_id'])
                up.setdefault(e['target_asset_id'], []).append(e['source_asset_id'])

        def walk(adj):
            seen, queue = {}, deque([(code_to_id[asset_code], 0)])
            while queue:
                node, d = queue.popleft()
                for nxt in adj.get(node, []):
                    if nxt not in seen and d < depth:
                        seen[nxt] = d + 1
                        queue.append((nxt, d + 1))
            return [{'asset_code': by_id[i]['asset_code'], 'phase_id': by_id[i]['phase_id'], 'name': by_id[i]['name'], 'hops': h}
                    for i, h in sorted(seen.items(), key=lambda kv: (kv[1], by_id[kv[0]]['asset_code']))]
        data = {'upstream': walk(up), 'downstream': walk(down)}
        phases = sorted({a['phase_id'] for a in data['upstream'] + data['downstream']})
        return self._item('trace_dependencies', {'asset_code': asset_code, 'depth': depth}, data,
                          f"{asset_code}: {len(data['upstream'])} upstream / {len(data['downstream'])} downstream assets across phases {phases}")

    def compare_dispatch_modes(self):
        data = self.evidence.comparisons(self.run_id)
        return self._item('compare_dispatch_modes', {}, data, f'{len(data)} persisted comparison(s) include this run')

    def evaluate_setpoints(self, dispatch_mode=None, manual_pump_fraction=None):
        request = dict(self.run()['request'])
        request.update({k: v for k, v in {'dispatch_mode': dispatch_mode, 'manual_pump_fraction': manual_pump_fraction}.items() if v is not None})
        if request['dispatch_mode'] != 'manual':
            request['manual_pump_fraction'] = None
        try:
            result = run_simulation(request)  # evaluation copy: not persisted, not actuated
            data = {'request': request, 'feasible': True, 'summary': result['summary'], 'validation': result['validation']}
            text = f"{request['dispatch_mode']} evaluated: all constraints held over {result['duration_hours']} h (not persisted)"
        except (ValueError, SimulationValidationError) as error:
            data, text = {'request': request, 'feasible': False, 'error': str(error)}, f'Setpoint rejected: {error}'
        return self._item('evaluate_setpoints', {'dispatch_mode': dispatch_mode, 'manual_pump_fraction': manual_pump_fraction}, data, text)

    def get_constraint_violations(self):
        run = self.run()
        data = {'validation': run['validation'], 'binding_rules': run['summary']['reasons'], 'flags': run['summary']['flags']}
        return self._item('get_constraint_violations', {}, data,
                          f"Validation {'passed' if run['validation']['passed'] else 'FAILED'}; {len(data['binding_rules'])} operating rule(s) bound during the run")

    def get_water_energy_balance(self):
        run = self.run()
        data = {'energy_wh': run['summary']['energy_wh'], 'water_m3': run['summary']['water_m3'],
                'max_abs_residual': run['validation'].get('max_abs_residual')}
        e = data['energy_wh']
        return self._item('get_water_energy_balance', {}, data,
                          f"Net grid {e['net_export'] / 1e6:+.1f} MWh, pumping {e['return_pump_consumption'] / 1e6:.1f} MWh; balances closed")

    def get_operational_kpis(self):
        k = self.run()['kpis']
        return self._item('get_operational_kpis', {}, k,
                          f"Electricity served {k.get('electrical_demand_fulfilment', 1):.1%}, water demand met {k.get('water_demand_fulfilment', 1):.1%}")

    # ---- B6 cross-phase evidence: sums over engine step outputs; no estimate is invented here. ----

    def _range(self, from_step, to_step):
        last = self.run()['duration_hours'] - 1
        if self.as_of is not None:
            last = min(last, self.as_of)
        a = 0 if from_step is None else from_step
        b = last if to_step is None else min(to_step, last)
        if not 0 <= a <= b:
            raise ValueError(f'empty step range {from_step}..{to_step} (last available hour {last + 1})')
        if self._steps is None:
            self._steps = {s['step_index']: s for s in (observable_step(s) for s in self.evidence.steps(self.run_id))}
        steps = [self._steps[i] for i in range(a, b + 1) if i in self._steps]
        if len(steps) != b - a + 1:
            raise ValueError('run steps are incomplete')
        return a, b, steps

    @staticmethod
    def _hours(steps):
        t0 = datetime.fromisoformat(steps[0]['timestamp_utc'].replace('Z', '+00:00'))
        t1 = datetime.fromisoformat(steps[0]['interval_end_utc'].replace('Z', '+00:00'))
        return (t1 - t0).total_seconds() / 3600

    def get_cross_phase_summary(self, from_step=None, to_step=None):
        """P1 hydrology/storage, P2 water, P3 grid and P4 energy over a step range, with their couplings."""
        a, b, steps = self._range(from_step, to_step)
        h = self._hours(steps)
        mwh = lambda key: sum(s[key] for s in steps) * h / 1e6
        tot = lambda key: sum(s[key] for s in steps)
        services = sorted({k for s in steps for k in s['supply']})
        delivered = {k: sum(s['supply'][k]['delivered_m3'] for s in steps if k in s['supply']) for k in services}
        shortfall = {k: sum(s['supply'][k]['shortfall_m3'] for s in steps if k in s['supply']) for k in services}
        categories = sorted({k for s in steps for k in s['load_demand_w']})
        demand = {k: sum(s['load_demand_w'][k] for s in steps) * h / 1e6 for k in categories}
        unserved = {k: sum(s['load_unserved_w'][k] for s in steps) * h / 1e6 for k in categories}
        dr001 = 'water_distribution_pumping' in demand or 'irrigation_pumping' in demand  # absent in runs before DR-001
        pumping = demand.get('water_distribution_pumping', 0) + demand.get('irrigation_pumping', 0) if dr001 else None
        return_pump = mwh('pump_power_w')
        pumped = tot('pump_withdrawal_m3')
        release = tot('turbine_release_m3')
        hydro = mwh('hydro_power_w')
        data = {
            'range': {'from_step': a, 'to_step': b, 'hours': len(steps), 'from_utc': steps[0]['timestamp_utc'], 'to_utc': steps[-1]['interval_end_utc']},
            'P1_hydrology_storage': {
                'rainfall_mm': tot('rainfall_mm'), 'natural_inflow_m3': tot('natural_inflow_m3'),
                'upper_storage_start_m3': steps[0]['upper_storage_start_m3'], 'upper_storage_end_m3': steps[-1]['upper_storage_end_m3'],
                'lower_storage_start_m3': steps[0]['lower_storage_start_m3'], 'lower_storage_end_m3': steps[-1]['lower_storage_end_m3'],
                'turbine_release_m3': release, 'upper_spill_m3': tot('upper_spill_m3'), 'lower_spill_m3': tot('lower_spill_m3'),
                'pumped_from_lower_m3': pumped, 'pump_return_arrival_m3': tot('pump_return_arrival_m3')},
            'P2_water': {
                'supply_withdrawal_m3': tot('supply_withdrawal_m3'), 'delivered_m3': delivered, 'shortfall_m3': shortfall,
                'hours_delivery_limited_by_pumping_power': sum('water_delivery_limited_by_pumping_power' in s['reasons'] for s in steps)},
            'P3_grid': {
                'import_mwh': mwh('import_w'), 'export_mwh': mwh('export_w'), 'net_export_mwh': mwh('export_w') - mwh('import_w'),
                'network_losses_mwh': mwh('losses_w'), 'demand_mwh': demand, 'unserved_mwh': unserved,
                'unserved_total_mwh': sum(unserved.values()), 'hours_with_unserved_load': sum(sum(s['load_unserved_w'].values()) > 1e-6 for s in steps),
                'grid_outage_hours': sum(OUTAGE in s['reasons'] for s in steps),
                'peak_distribution_transformer_loading_fraction': max(s['distribution_transformer_loading_fraction'] for s in steps),
                'hours_distribution_transformer_at_or_above_80_percent': sum(s['distribution_transformer_loading_fraction'] >= 0.8 for s in steps)},
            'P4_energy': {
                'hydro_generation_mwh': hydro, 'solar_generation_mwh': mwh('solar_ac_w'), 'return_pump_mwh': return_pump,
                'solar_curtailed_mwh': mwh('curtailed_solar_w'), 'hydro_curtailed_mwh': mwh('curtailed_hydro_w')},
            'couplings': {
                'rainfall_to_storage': 'natural inflow and storage change of the upper reservoir (P1) over the range',
                'hydro_kwh_per_m3_released': hydro * 1e3 / release if release > 0 else None,
                'return_pump_kwh_per_m3_pumped': return_pump * 1e3 / pumped if pumped > 0 else None,
                'return_pump_mwh_coincident_with_solar': sum(min(s['pump_power_w'], s['solar_ac_w']) for s in steps) * h / 1e6,
                'water_pumping_mwh': pumping, 'water_pumping_share_of_demand': pumping / sum(demand.values()) if dr001 and demand else None,
                'water_pumping_unserved_mwh': unserved.get('water_distribution_pumping', 0) + unserved.get('irrigation_pumping', 0) if dr001 else None},
            'consistency': self._consistency(a, b, {'solar_generation': mwh('solar_ac_w'), 'hydro_generation': hydro, 'import': mwh('import_w'),
                                                     'export': mwh('export_w'), 'return_pump_consumption': return_pump}),
            'basis': 'Sums of engine step outputs (observable view). Coincident solar/return-pump energy is a timing overlap, not attribution.',
        }
        p3 = data['P3_grid']
        return self._item('get_cross_phase_summary', {'from_step': a, 'to_step': b}, data,
            f"Hours {a + 1}-{b + 1}: hydro {hydro:.1f} MWh, solar {data['P4_energy']['solar_generation_mwh']:.1f} MWh, "
            f"return pumping {return_pump:.1f} MWh, net grid {p3['net_export_mwh']:+.1f} MWh, unserved {p3['unserved_total_mwh']:.1f} MWh, "
            f"water shortfall {sum(shortfall.values()):,.0f} m³")

    def _consistency(self, a, b, totals_mwh):
        """Range totals against the persisted run summary (only when the range is the whole run)."""
        run = self.run()
        if self.as_of is not None or a != 0 or b != run['duration_hours'] - 1:
            return {'checked': False, 'reason': 'partial range; run summary covers the whole run'}
        energy = run['summary']['energy_wh']
        diffs = {k: abs(v * 1e6 - energy[k]) / max(1.0, abs(energy[k])) for k, v in totals_mwh.items() if k in energy}
        return {'checked': True, 'max_relative_difference': max(diffs.values()) if diffs else None, 'fields': sorted(diffs)}

    def get_pumping_energy_breakdown(self, step=None, from_step=None, to_step=None):
        """DR-001 distribution and irrigation pumping: per-stage lift at a step, per-service energy over a range,
        and pumping energy attributable to unaccounted water (metered conveyed minus metered delivered)."""
        self._check_step(step)
        a, b, steps = self._range(from_step, to_step)
        if any('pumping_stages' not in s for s in steps):
            raise ValueError('run predates the DR-001 pumping model (no per-stage pumping data); re-run it on the current engine')
        h = self._hours(steps)
        per = {}
        for s in steps:
            for stage in s['pumping_stages'].values():
                e = per.setdefault(stage['service'], {'category': stage['category'], 'energy_mwh': 0.0})
                e['energy_mwh'] += stage['power_w'] * h / 1e6
        for service, e in per.items():
            conveyed = sum(s['supply'].get(service, {}).get('conveyed_m3', 0) for s in steps)
            delivered = sum(s['supply'].get(service, {}).get('delivered_m3', 0) for s in steps)
            e.update(conveyed_m3=conveyed, delivered_m3=delivered,
                     kwh_per_m3_delivered=e['energy_mwh'] * 1e3 / delivered if delivered > 0 else None)
            unaccounted = max(0.0, conveyed - delivered)
            e['unaccounted_m3'] = unaccounted
            e['pumping_mwh_for_unaccounted_water'] = e['energy_mwh'] * unaccounted / conveyed if conveyed > 0 else 0.0
        at = None
        if step is not None:
            s = self._range(step, step)[2][0]
            at = {'step': step, 'stages': s['pumping_stages'], 'water_distribution_pumping_w': s['water_distribution_pumping_w'],
                  'irrigation_pumping_w': s['irrigation_pumping_w'],
                  'unserved_w': {k: s['load_unserved_w'].get(k, 0) for k in ('water_distribution_pumping', 'irrigation_pumping')}}
        data = {'range': {'from_step': a, 'to_step': b}, 'by_service': per, 'at_step': at,
                'basis': ('DR-001 / ADR 0010: lift = destination elevation + residual + friction - source stage; P = rho g Q lift / eta '
                          '(eta 0.75 provisional). Unaccounted water = metered conveyed - metered delivered; it includes normal '
                          'distribution losses, so its pumping energy is an upper bound for any leak share.')}
        total = sum(e['energy_mwh'] for e in per.values())
        lost = sum(e['pumping_mwh_for_unaccounted_water'] for e in per.values())
        return self._item('get_pumping_energy_breakdown', {'step': step, 'from_step': a, 'to_step': b}, data,
                          f"Hours {a + 1}-{b + 1}: distribution and irrigation pumping {total:.2f} MWh; "
                          f"{lost:.2f} MWh attributable to unaccounted water")

    def get_outage_impact(self, from_step=None, to_step=None):
        """Grid-outage and load-shed hours with their water consequences (E1: unpowered pumping limits delivery)."""
        a, b, steps = self._range(from_step, to_step)
        h = self._hours(steps)
        outage = [s for s in steps if OUTAGE in s['reasons']]
        shed = [s for s in steps if OUTAGE not in s['reasons'] and sum(s['load_unserved_w'].values()) > 1e-6]

        def impact(group):
            if not group:
                return None
            cats = sorted({k for s in group for k in s['load_unserved_w']})
            services = sorted({k for s in group for k in s['supply']})
            return {'hours': [s['step_index'] for s in group], 'from_utc': group[0]['timestamp_utc'], 'to_utc': group[-1]['interval_end_utc'],
                    'unserved_mwh': {k: sum(s['load_unserved_w'][k] for s in group) * h / 1e6 for k in cats},
                    'water_shortfall_m3': {k: sum(s['supply'][k]['shortfall_m3'] for s in group if k in s['supply']) for k in services},
                    'hours_delivery_limited_by_pumping_power': sum('water_delivery_limited_by_pumping_power' in s['reasons'] for s in group),
                    'hydro_mwh': sum(s['hydro_power_w'] for s in group) * h / 1e6, 'return_pump_mwh': sum(s['pump_power_w'] for s in group) * h / 1e6,
                    # DR-002: treated water served from the service tanks, and the lowest level reached (None before DR-002).
                    'tank_release_m3': ({k: sum(s['service_storage'][k]['release_m3'] for s in group) for k in group[0]['service_storage']}
                                        if all(s.get('service_storage') for s in group) else None),
                    'tank_lowest_m3': ({k: min(s['service_storage'][k]['end_m3'] for s in group) for k in group[0]['service_storage']}
                                       if all(s.get('service_storage') for s in group) else None)}
        data = {'range': {'from_step': a, 'to_step': b}, 'grid_outage': impact(outage), 'load_shedding_without_outage': impact(shed),
                'basis': 'Outage hours carry the engine reason grid_outage_safe_shutdown_no_islanding (no islanding: generation and '
                         'return pumps stop safely). Shortfalls are engine results, not estimates.'}
        short = sum(sum(g['water_shortfall_m3'].values()) for g in (data['grid_outage'],) if g)
        return self._item('get_outage_impact', {'from_step': a, 'to_step': b}, data,
                          f"{len(outage)} grid-outage hour(s), {len(shed)} other load-shed hour(s) in hours {a + 1}-{b + 1}; "
                          f"water shortfall during outage {short:,.0f} m³")

    # ------------------------------------------------------------ C9 HydroFlow (read-only)
    def get_hydroflow_evidence(self):
        """Persisted HydroFlow records: accepted CFD cases, the latest surrogate and its test metrics against the
        predeclared targets, and recent optimisation studies with verification and human decision. Never runs CFD."""
        fetch = getattr(self.evidence, 'hydroflow', None)
        d = fetch() if fetch else {'available': False}
        cases = [c for c in d.get('cases', []) if c.get('status') == 'accepted' and c.get('performance')]
        model = (d.get('models') or [None])[0]
        studies = (d.get('studies') or [])[:3]
        data = {'available': bool(d.get('available')), 'accepted_cases': len(cases),
                'rejected_cases': sum(c.get('status') == 'rejected' for c in d.get('cases', [])),
                'best_efficiency_case': None, 'model': None, 'studies': studies}
        if cases:
            b = max(cases, key=lambda c: c['performance']['runner_hydraulic_efficiency'])
            data['best_efficiency_case'] = {'case_id': b['case_id'], 'inputs': b['inputs'], 'provenance': b.get('provenance', 'cfd_solved'),
                                            'performance': {k: b['performance'][k] for k in ('runner_head_m', 'shaft_power_w', 'runner_hydraulic_efficiency')}}
        if model:
            t = (model.get('metrics') or {}).get('test') or {}
            data['model'] = {'model_id': model['model_id'], 'deployable': bool(model.get('deployable')),
                             'efficiency_mae_pp': t.get('efficiency_mae_pp'), 'power_mean_rel_error': t.get('power_mean_rel_error'),
                             'n_test': (model.get('metrics') or {}).get('n_test'), 'targets': model.get('targets_declared')}
        summary = (f"HydroFlow: {len(cases)} accepted CFD case(s)" + (f", surrogate {model['model_id']}" if model else ', no surrogate')
                   if data['available'] else 'HydroFlow records unavailable')
        return self._item('get_hydroflow_evidence', {}, data, summary)
