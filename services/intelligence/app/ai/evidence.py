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

    def __init__(self, base_url, timeout=30):
        self.base, self.timeout = base_url.rstrip('/'), timeout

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
    def inspections(self, asset_code=None): return self._get('/api/inspection/images', asset_code=asset_code)
    def graph(self): return self._get('/api/registry/graph')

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

    def observations(self, run_id, asset_code, metric=None):
        return [o for o in self.monitoring['observations'] if o['asset_code'] == asset_code and (metric is None or o['metric_code'] == metric)]

    def comparisons(self, run_id): return self._comparisons

    def inspections(self, asset_code=None):
        return [{**i['image'], 'analysis': i['analysis']} for i in self.catalog['images'] if asset_code in (None, i['image']['asset_code'])]

    def graph(self): return self._graph

    def forecast(self, run_id, step):
        from ..forecast_contracts import project_history
        from ..forecasting import forecast
        return forecast(dict(schema_version='1.0.0', simulation_run_id=run_id, scenario_id=self.result['scenario_id'],
            as_of_step=step, dispatch_mode=self.result['dispatch_mode'], manual_pump_fraction=self.result['manual_pump_fraction'],
            history=project_history(self.result['steps'][step - 23:step + 1])))
