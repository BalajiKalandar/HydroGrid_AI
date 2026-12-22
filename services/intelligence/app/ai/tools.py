"""The twelve structured evidence tools of spec 05. Every call returns an evidence item with a stable
evidence_id, its arguments, retrieval time, a one-line summary and the data. Tools only read validated
evidence; evaluate_setpoints runs the engine on a copy and never persists or actuates anything."""
from collections import deque
from datetime import datetime, timezone
from uuid import UUID, uuid5
from ..config import canonical_sha256
from ..simulation import run_simulation, SimulationValidationError
from .evidence import observable, observable_run

NAMESPACE = UUID('7760d429-7d92-5ab8-b5b6-e4d56987625f')
PHYSICAL = {'hydraulic_connects', 'electrical_connects', 'mechanical_connects', 'serves', 'depends_on'}
TOOL_NAMES = ['get_system_state', 'get_asset_state', 'get_sensor_history', 'get_active_anomalies', 'analyze_inspection', 'get_forecast',
              'trace_dependencies', 'compare_dispatch_modes', 'evaluate_setpoints', 'get_constraint_violations',
              'get_water_energy_balance', 'get_operational_kpis']


class Tools:
    def __init__(self, evidence, run_id):
        self.evidence, self.run_id = evidence, run_id
        self.items = []
        self._run = None

    def _item(self, tool, args, data, summary):
        item = {'evidence_id': str(uuid5(NAMESPACE, f'evidence/{self.run_id}/{tool}/{canonical_sha256(args)}')),
                'tool': tool, 'args': args, 'retrieved_at_utc': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
                'summary': summary, 'data': data}
        self.items.append(item)
        return item

    def run(self):
        if self._run is None:
            self._run = observable_run(self.evidence.run(self.run_id))
        return self._run

    def get_system_state(self, step):
        state = observable(self.evidence.state(self.run_id, step))
        r = state['reservoirs']
        return self._item('get_system_state', {'step': step}, state,
                          f"Hour {step + 1}: upper {r['upper']['storage_m3'] / 1e6:.2f} MCM, lower {r['lower']['storage_m3'] / 1e6:.2f} MCM")

    def get_asset_state(self, asset_code, step):
        readings = [o for o in self.evidence.observations(self.run_id, asset_code) if o['step_index'] == step]
        data = [{k: o[k] for k in ('metric_code', 'observed_value', 'unit', 'quality_flag', 'timestamp_utc')} for o in readings]
        good = [f"{d['metric_code']}={d['observed_value']:.4g} {d['unit']}" for d in data if d['observed_value'] is not None]
        return self._item('get_asset_state', {'asset_code': asset_code, 'step': step}, data,
                          f"{asset_code} readings: {', '.join(good) or 'no simulated channels'}")

    def get_sensor_history(self, asset_code, metric):
        series = [{k: o[k] for k in ('step_index', 'timestamp_utc', 'observed_value', 'quality_flag')}
                  for o in sorted(self.evidence.observations(self.run_id, asset_code, metric), key=lambda o: o['step_index'])]
        return self._item('get_sensor_history', {'asset_code': asset_code, 'metric': metric}, series,
                          f'{len(series)} {metric} readings for {asset_code}')

    def get_active_anomalies(self, step=None):
        found = [a for a in self.evidence.anomalies(self.run_id) if step is None or a['start_step'] <= step <= a['end_step']]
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
        step = self.run()['duration_hours'] - 1 if step is None else step
        if step < 23:
            return self._item('get_forecast', {'step': step}, {'available': False},
                '24 completed hours are required for the baseline forecast; insufficient history at this cutoff')
        result = self.evidence.forecast(self.run_id, step)
        # Compact evidence excludes full engineering traces and synthetic assumed event schedules.
        data = {k: result[k] for k in ('forecast_id', 'issued_at_utc', 'horizon_hours', 'model_version',
            'data_basis', 'points', 'recommendation', 'validation', 'solvers', 'limitations')}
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
