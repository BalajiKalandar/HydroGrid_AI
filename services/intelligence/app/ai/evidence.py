"""Evidence sources for AI tools. The API owns persistence, so production evidence is read over HTTP;
tests use an in-memory source built from the same engine/monitoring outputs.

observable() removes ground truth an operator could not see: injected scenario events, the leak flag
and metered-impossible leakage volumes. Equipment protection statuses (running/standby/faulted) stay,
because a unit trip is a real SCADA signal; a leak is only known through detection.
"""
import json
import urllib.parse
import urllib.request

HIDDEN_REASONS = {'pipeline_leak_active'}


def observable(state):
    state = json.loads(json.dumps(state))  # deep copy; never mutate cached evidence
    state.pop('active_events', None)
    for key in ('reasons', 'flags'):
        if key in state:
            state[key] = [r for r in state[key] if r not in HIDDEN_REASONS]
    for entry in (state.get('water', {}).get('supply') or {}).values():
        for hidden in ('leakage_m3', 'distribution_loss_m3'):  # unmetered; intake and treated output are metered
            entry.pop(hidden, None)
    state['evidence_note'] = 'Observable view: scenario ground truth (injected events, leak volumes) removed.'
    return state


STEP_FIELDS = ('step_index', 'timestamp_utc', 'interval_end_utc', 'reasons', 'flags', 'rainfall_mm', 'poa_w_m2',
               'upper_storage_start_m3', 'upper_storage_end_m3', 'lower_storage_start_m3', 'lower_storage_end_m3',
               'natural_inflow_m3', 'turbine_release_m3', 'upper_spill_m3', 'lower_spill_m3', 'pump_withdrawal_m3',
               'pump_return_arrival_m3', 'supply_withdrawal_m3', 'supply', 'water_distribution_pumping_w', 'irrigation_pumping_w',
               'service_storage',  # DR-002 tank levels are metered by operators
               'pumping_stages', 'hydro_power_w', 'hydro_unit_status', 'solar_ac_w', 'curtailed_solar_w', 'curtailed_hydro_w',
               'pump_power_w', 'pump_unit_status', 'load_demand_w', 'load_served_w', 'load_unserved_w', 'import_w', 'export_w',
               'losses_w', 'main_transformer_loading_fraction', 'distribution_transformer_loading_fraction',
               'distribution_transformers_available')


def observable_step(step):
    """Allowlisted step fields (new engine fields stay hidden until reviewed), minus unmetered truth."""
    out = json.loads(json.dumps({k: step[k] for k in STEP_FIELDS if k in step}))
    out['reasons'] = [r for r in out.get('reasons', []) if r not in HIDDEN_REASONS]
    out['flags'] = [r for r in out.get('flags', []) if r not in HIDDEN_REASONS]
    for entry in (out.get('supply') or {}).values():
        for hidden in ('leakage_m3', 'distribution_loss_m3'):
            entry.pop(hidden, None)
    return out


def observable_run(run):
    """Run record without truth-only fields (total leakage volume, leak reason)."""
    run = json.loads(json.dumps(run))
    summary = run.get('summary') or {}
    (summary.get('water_m3') or {}).pop('leakage', None)
    for key in ('reasons', 'flags'):
        if key in summary:
            summary[key] = [r for r in summary[key] if r not in HIDDEN_REASONS]
    return run


class HttpEvidence:
    """Reads validated, persisted evidence from the API service (internal REST)."""

    def __init__(self, base_url, timeout=30, version_id=None):
        # version_id: a Project Studio twin version; None means the built-in HG-001 registry.
        self.base, self.timeout, self.version_id = base_url.rstrip('/'), timeout, version_id

    def _get(self, path, **query):
        q = {k: v for k, v in query.items() if v is not None}
        url = f"{self.base}{path}{'?' + urllib.parse.urlencode(q) if q else ''}"
        with urllib.request.urlopen(url, timeout=self.timeout) as response:
            return json.load(response)

    def run(self, run_id): return self._get(f'/api/runs/{run_id}')
    def state(self, run_id, step): return self._get(f'/api/runs/{run_id}/state', step=step)
    def anomalies(self, run_id): return self._get(f'/api/runs/{run_id}/anomalies')
    def observations(self, run_id, asset_code, metric=None): return self._get(f'/api/runs/{run_id}/observations', asset_code=asset_code, metric_code=metric)
    def comparisons(self, run_id): return self._get(f'/api/runs/{run_id}/comparisons')
    def inspections(self, asset_code=None):
        # Inspection imagery exists only for the built-in HG-001 case; project twins have none.
        return [] if self.version_id else self._get('/api/inspection/images', asset_code=asset_code)

    def graph(self):
        return self._get(f'/api/versions/{self.version_id}/graph') if self.version_id else self._get('/api/registry/graph')

    def hydroflow(self):
        # HydroFlow evidence belongs to the synthetic reference runner (HG-001 Phase 2), not to project twins.
        if self.version_id:
            return {'available': False, 'reason': 'HydroFlow evidence exists only for the built-in HG-001 reference runner'}
        try:
            return {'available': True, 'cases': self._get('/api/hydroflow/cases'), 'models': self._get('/api/hydroflow/models'),
                    'studies': self._get('/api/hydroflow/studies')}
        except Exception as error:  # noqa: BLE001 - optional module; absence is reported, not raised
            return {'available': False, 'reason': type(error).__name__}
    def steps(self, run_id): return self._get(f'/api/runs/{run_id}/steps', **{'from': 0, 'to': 71})

    def forecast(self, run_id, step):
        request = urllib.request.Request(f'{self.base}/api/runs/{run_id}/forecast',
            data=json.dumps({'as_of_step': step}).encode(), headers={'Content-Type': 'application/json'}, method='POST')
        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            return json.load(response)


class LocalEvidence:
    """In-memory evidence with the same shapes as the API responses (tests and offline evaluation)."""

    def __init__(self, result, monitoring, registry, inspection_catalog, comparisons=()):
        self.result, self.monitoring, self.catalog, self._comparisons = result, monitoring, inspection_catalog, list(comparisons)
        assets, edges, _ = registry
        self._graph = {'assets': [{'asset_id': a['asset_id'], 'asset_code': a['asset_code'], 'phase_id': a['phase_id'],
                                   'asset_type': a['asset_type'], 'name': a['name']} for a in assets],
                       'connections': [{k: e[k] for k in ('source_asset_id', 'target_asset_id', 'connection_type')} for e in edges]}

    def run(self, run_id):
        r = self.result
        return {k: r[k] for k in ('simulation_run_id', 'scenario_id', 'scenario_name', 'dispatch_mode', 'start_utc', 'end_utc', 'request',
                                  'duration_hours', 'summary', 'validation', 'limitations')} | {'kpis': self.result.get('kpis', {})}

    def state(self, run_id, step):
        s = self.result['steps'][step]
        return {'simulation_run_id': run_id, 'step_index': step, 'timestamp_utc': s['interval_end_utc'],
                'reservoirs': {'upper': {'storage_m3': s['upper_storage_end_m3'], 'level_m': s['upper_level_end_m']},
                               'lower': {'storage_m3': s['lower_storage_end_m3'], 'level_m': s['lower_level_end_m']}},
                'hydro': {'status': s['hydro_unit_status'], 'power_w': s['hydro_power_w']},
                'pumps': {'status': s['pump_unit_status'], 'power_w': s['pump_power_w']},
                'solar': {'ac_w': s['solar_ac_w']},
                'grid': {'import_w': s['import_w'], 'export_w': s['export_w'], 'unserved_w': s['load_unserved_w'],
                         'distribution_transformer_loading_fraction': s['distribution_transformer_loading_fraction']},
                'water': {'supply': s['supply']}, 'active_events': s['active_events'], 'reasons': s['reasons'], 'flags': s['flags']}

    def anomalies(self, run_id): return self.monitoring['anomalies']
    def steps(self, run_id): return self.result['steps']

    def observations(self, run_id, asset_code, metric=None):
        return [o for o in self.monitoring['observations'] if o['asset_code'] == asset_code and (metric is None or o['metric_code'] == metric)]

    def comparisons(self, run_id): return self._comparisons

    def inspections(self, asset_code=None):
        return [{**i['image'], 'analysis': i['analysis']} for i in self.catalog['images'] if asset_code in (None, i['image']['asset_code'])]

    def graph(self): return self._graph

    def hydroflow(self): return {'available': False, 'reason': 'offline evaluation has no HydroFlow records'}

    def forecast(self, run_id, step):
        from ..forecast_contracts import project_history
        from ..forecasting import forecast
        return forecast(dict(schema_version='1.0.0', simulation_run_id=run_id, scenario_id=self.result['scenario_id'],
            as_of_step=step, dispatch_mode=self.result['dispatch_mode'], manual_pump_fraction=self.result['manual_pump_fraction'],
            history=project_history(self.result['steps'][step - 23:step + 1])))
