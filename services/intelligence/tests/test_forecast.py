"""B2 causal 24 h forecast: future erasure, history rules, conservation, boundaries, advisory recommendation."""
import ast
import copy
from functools import lru_cache
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.ai.assistant import assess
from app.ai.evidence import LocalEvidence
from app.config import load_case
from app.contracts import AiAssessment
from app.forecast_contracts import ForecastInput, ForecastResult, project_history
from app.forecasting import forecast
from app.inspection import catalog
from app.monitoring import monitoring
from app.registry import registry
from app.simulation import run_simulation
from app.simulation.settings import scenarios

RUN_ID = '11111111-1111-4111-8111-111111111111'
T = '2025-01-01T00:00:00Z'


def request(scenario_id='SCN-001', mode='hybrid', fraction=None):
    sc = scenarios()[scenario_id]
    return dict(schema_version='1.0.0', scenario_id=scenario_id, dispatch_mode=mode, duration_hours=48,
                start_utc=sc.default_start_utc, **({'manual_pump_fraction': fraction} if fraction is not None else {}))


@lru_cache(maxsize=None)
def result(scenario_id='SCN-001', mode='hybrid', fraction=None):
    return run_simulation(request(scenario_id, mode, fraction))


def forecast_input(r, step, **changes):
    value = dict(schema_version='1.0.0', simulation_run_id=RUN_ID, scenario_id=r['scenario_id'], as_of_step=step,
                 dispatch_mode=r['dispatch_mode'], manual_pump_fraction=r['manual_pump_fraction'],
                 history=project_history(r['steps'][step - 23:step + 1]))
    value.update(changes)
    return value


@lru_cache(maxsize=None)
def baseline(step=23):
    return forecast(forecast_input(result(), step))


def test_future_erasure_identical_history_gives_identical_forecast():
    """A pump trip after the cutoff changes the realized future but must not change the forecast."""
    sc = scenarios()['SCN-001'].model_dump()
    sc['physical_events'] = sc['physical_events'] + [dict(event_type='pump_trip', target_asset_code='HG001-P4-PMP001',
        start_offset_h=30, duration_h=12, parameters={})]
    altered = run_simulation(request(), scenario=type(scenarios()['SCN-001']).model_validate(sc))
    original = result()
    assert project_history(altered['steps'][:24]) == project_history(original['steps'][:24]), 'histories must match'
    assert altered['steps'][30]['pump_unit_status'] != original['steps'][30]['pump_unit_status'], 'futures must differ'
    a, b = forecast(forecast_input(altered, 23)), forecast(forecast_input(original, 23))
    assert a == b
    assert all(s['pump_unit_status'][0] != 'faulted' for s in a['steps']), 'unknown future fault leaked into forecast'


def test_forecast_module_never_reads_realized_forcing_or_scenario_catalog():
    tree = ast.parse(Path(__file__).parents[1].joinpath('app/forecasting.py').read_text(encoding='utf-8'))
    used = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)} | {n.attr for n in ast.walk(tree) if isinstance(n, ast.Attribute)}
    used |= {a.name for n in ast.walk(tree) if isinstance(n, ast.ImportFrom) for a in n.names}
    assert not used & {'run_simulation', 'window', 'annual_forcing', 'scenarios', 'load_forcing'}


def test_history_projection_is_an_allowlist():
    row = project_history(result()['steps'][:1])[0]
    assert set(row) == set(ForecastInput.model_fields['history'].annotation.__args__[0].model_fields)
    assert 'active_events' not in row and 'reasons' not in row


@pytest.mark.parametrize('change', [
    dict(as_of_step=22),
    dict(history='short'),
    dict(history='gap'),
    dict(history='shifted'),
    dict(dispatch_mode='manual', manual_pump_fraction=None),
    dict(manual_pump_fraction=1.5, dispatch_mode='manual'),
])
def test_insufficient_or_malformed_history_is_rejected(change):
    value = forecast_input(result(), 30)
    history = value['history']
    kind = change.get('history')
    if kind == 'short':
        change = dict(history=history[1:])
    elif kind == 'gap':
        change = dict(history=history[:10] + [history[11]] + history[11:])
    elif kind == 'shifted':
        change = dict(as_of_step=31)
    with pytest.raises(ValidationError):
        ForecastInput.model_validate({**value, **change})


def test_result_contract_timeline_and_conservation():
    r, out = result(), baseline()
    ForecastResult.model_validate(out)
    assert out['issued_at_utc'] == r['steps'][23]['interval_end_utc'] and out['horizon_hours'] == 24
    assert out['synthetic'] is True and out['provenance'] == 'calculated'
    first = out['steps'][0]
    assert first['upper_storage_start_m3'] == pytest.approx(r['steps'][23]['upper_storage_end_m3'])
    case = load_case()
    for prev, s in zip([None] + out['steps'][:-1], out['steps']):
        if prev:
            assert s['upper_storage_start_m3'] == pytest.approx(prev['upper_storage_end_m3'])
        assert case['upper']['min_storage_m3'] - 1e-6 <= s['upper_storage_end_m3'] <= case['upper']['full_storage_m3'] + 1e-6
        assert not (s['import_w'] > 0 and s['export_w'] > 0)
        assert s['import_w'] <= case['grid']['import_limit_w'] + 1e-6
    for c in out['candidates']:
        assert c['feasible']
        residuals = c['validation']['max_abs_residual']
        assert max(v for k, v in residuals.items() if k.endswith('_m3')) < 1e-3
        assert residuals['residual_electricity_w'] < 1.0


def test_recommendation_is_advisory_and_lowest_ranked():
    out = baseline()
    rec = out['recommendation']
    assert rec['requires_human_approval'] is True and rec['executable'] is False
    best = min((c for c in out['candidates'] if c['feasible']), key=lambda c: c['ranking_key'])
    assert rec['dispatch_mode'] == best['dispatch_mode']
    assert {c['dispatch_mode'] for c in out['candidates']} == {'water_priority', 'grid_priority', 'hybrid'}


def test_forecast_is_deterministic():
    value = forecast_input(result(), 23)
    assert forecast(value) == forecast(copy.deepcopy(value))


def test_manual_mode_adds_bounded_candidate():
    r = result('SCN-001', 'manual', 0.5)
    out = forecast(forecast_input(r, 23))
    assert [c['dispatch_mode'] for c in out['candidates']][-1] == 'manual'
    assert out['manual_pump_fraction'] == 0.5 and out['dispatch_mode'] == 'manual'


def test_known_outages_at_cutoff_persist_through_horizon():
    value = forecast_input(result(), 23)
    last = value['history'][-1]
    last.update(pump_unit_status=['faulted', last['pump_unit_status'][1]], distribution_transformers_available=1)
    out = forecast(value)
    assert all(s['pump_unit_status'][0] == 'faulted' for s in out['steps'])
    assert out != baseline()


def test_grid_outage_at_cutoff_means_no_exchange():
    value = forecast_input(result(), 23)
    value['history'][-1]['grid_outage'] = True
    out = forecast(value)
    assert all(s['import_w'] == 0 and s['export_w'] == 0 for s in out['steps'])


@pytest.mark.parametrize('upper', ['full', 'min'])
def test_full_and_empty_storage_at_cutoff_stay_feasible_and_bounded(upper):
    case = load_case()
    value = forecast_input(result(), 23)
    last = value['history'][-1]
    last['upper_storage_end_m3'] = case['upper']['full_storage_m3'] if upper == 'full' else case['upper']['min_storage_m3']
    last['upper_recycled_end_m3'] = min(last['upper_recycled_end_m3'], last['upper_storage_end_m3'])
    out = forecast(value)
    ForecastResult.model_validate(out)
    u = case['upper']
    for s in out['steps']:
        assert 0 <= s['upper_storage_end_m3'] <= u['full_storage_m3'] + 1e-6
        if s['upper_storage_start_m3'] <= u['min_storage_m3']:
            # Same rule as engine validation: controlled releases never draw below minimum storage;
            # only natural loss (evaporation) may, and it must be the whole decrease.
            assert s['hydro_power_w'] == 0 and s['upper_spill_m3'] == 0
            assert s['upper_storage_end_m3'] >= s['upper_storage_start_m3'] - s['upper_evaporation_m3'] - 1e-6


def test_storage_outside_design_limits_is_rejected():
    value = forecast_input(result(), 23)
    value['history'][-1]['upper_storage_end_m3'] = load_case()['upper']['full_storage_m3'] * 1.1
    with pytest.raises(ValueError, match='outside design limits'):
        forecast(value)


def test_forecast_route_contract_and_rejection():
    from fastapi.testclient import TestClient
    import app.main as main
    client = TestClient(main.app)
    ok = client.post('/forecasts', json=forecast_input(result(), 23))
    assert ok.status_code == 200
    ForecastResult.model_validate(ok.json())
    assert client.post('/forecasts', json=forecast_input(result(), 23, as_of_step=22)).status_code == 422


def test_assistant_forecast_tool_is_cited_hypothesis_and_needs_history():
    r = result()
    ev = LocalEvidence(r, monitoring(r), registry(), catalog())
    out = assess('What is the forecast for the next 24 hours?', r['simulation_run_id'], 30, ev, created_at=T)
    AiAssessment.model_validate(out)
    forecast_findings = [f for f in out['findings'] if 'synthetic baseline' in f['statement']]
    assert forecast_findings and forecast_findings[0]['status'] == 'hypothesis'
    assert all(a['executable'] is False and a['requires_human_approval'] for a in out['recommended_actions'])
    early = assess('forecast tomorrow', r['simulation_run_id'], 10, ev, created_at=T)
    assert any('insufficient history' in f['statement'] for f in early['findings'])


def test_hourly_schedule_is_advisory_and_never_worse_than_its_base_mode():
    """Policy rollout keeps the base mode unless an hour strictly improves the lexicographic key."""
    for scenario, step in (('SCN-001', 23), ('SCN-004', 40)):
        out = forecast(forecast_input(result(scenario), step))
        ForecastResult.model_validate(out)
        s = out['schedule']
        base = next(c for c in out['candidates'] if c['dispatch_mode'] == s['base_mode'])
        assert s['base_mode'] == out['recommendation']['dispatch_mode']
        assert s['ranking_key'] <= base['ranking_key']
        assert s['requires_human_approval'] is True and s['executable'] is False
        assert s['changed_hours'] == sum(m != s['base_mode'] for m in s['hourly_modes'])
        assert s['validation']['passed'] and max(s['validation']['max_abs_residual'].values()) < 1e-6
        if s['changed_hours'] == 0:
            assert s['ranking_key'] == base['ranking_key']
    assert out['schedule']['changed_hours'] > 0 and out['schedule']['ranking_key'] < base['ranking_key']
