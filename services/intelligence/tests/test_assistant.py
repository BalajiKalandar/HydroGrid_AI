"""M6 deterministic assistant: evidence citation, hidden-truth isolation, advisory-only actions, schema."""
import copy
from functools import lru_cache
import pytest
from pydantic import ValidationError
from app.ai.assistant import assess, intents_for
from app.ai.evidence import LocalEvidence
from app.contracts import AiAssessment, Action
from app.inspection import catalog
from app.monitoring import monitoring
from app.registry import registry
from app.simulation import run_simulation
from app.simulation.settings import scenarios

T = '2025-01-01T00:00:00Z'


@lru_cache(maxsize=None)
def result(scenario_id, mode='water_priority'):
    sc = scenarios()[scenario_id]
    return run_simulation(dict(schema_version='1.0.0', scenario_id=scenario_id, dispatch_mode=mode, duration_hours=48, start_utc=sc.default_start_utc))


def evidence(r):
    return LocalEvidence(r, monitoring(r), registry(), catalog())


def ask(question, scenario_id, mode='water_priority', step=None, r=None):
    r = r or result(scenario_id, mode)
    out = assess(question, r['simulation_run_id'], step, evidence(r), created_at=T)
    AiAssessment.model_validate(out)  # schema + every finding cites retrieved evidence
    return out


def test_intent_routing():
    assert intents_for('Are we losing water?') == ['leak']
    assert set(intents_for('Why did pump 1 trip and was the grid overloaded?')) >= {'equipment', 'grid'}
    assert intents_for('hello') == ['overview']


def test_leak_answer_cites_detector_evidence_and_stays_advisory():
    out = ask('Is there a leak in the water network?', 'SCN-009')
    leak = [f for f in out['findings'] if f['statement'].startswith('Leak alarm on HG001-P4-MZN001')]
    assert leak and leak[0]['status'] == 'confirmed'
    tools = {e['tool'] for e in out['evidence_refs']}
    assert {'get_active_anomalies', 'get_sensor_history', 'trace_dependencies'} <= tools
    assert all(c['status'] == 'hypothesis' for c in out['probable_causes'])  # location is not known
    assert all(a['requires_human_approval'] for a in out['recommended_actions'])
    assert out['llm_used'] is False and 'advisory only' in out['constraint_status']['actuation']


def test_assistant_never_sees_ground_truth():
    r = result('SCN-009')
    blind = copy.deepcopy(r)
    for s in blind['steps']:
        s['active_events'] = []
        s['reasons'] = [x for x in s['reasons'] if x != 'pipeline_leak_active']
    normal = ask('Is there a leak?', 'SCN-009', step=20)
    hidden = ask('Is there a leak?', 'SCN-009', step=20, r=blind)
    assert [f['statement'] for f in normal['findings']] == [f['statement'] for f in hidden['findings']]
    tools_data = evidence(r)
    from app.ai.tools import Tools
    state = Tools(tools_data, r['simulation_run_id']).get_system_state(20)['data']
    assert 'active_events' not in state and 'pipeline_leak_active' not in state['reasons']
    assert all('leakage_m3' not in v for v in state['water']['supply'].values())


def test_no_leak_answer_on_a_normal_run():
    out = ask('Are we losing water?', 'SCN-001')
    assert out['findings'][0]['statement'].startswith('No leak alarm')


def test_equipment_fault_is_confirmed_by_protection_status():
    out = ask('Why is pump 1 not running?', 'SCN-007', step=10)
    assert any('pump 1 faulted' in f['statement'] for f in out['findings'])
    assert any(c['status'] == 'confirmed' and 'PMP001' in c['cause'] for c in out['probable_causes'])


def test_grid_outage_answer():
    out = ask('Was there a grid outage?', 'SCN-010', step=13)
    assert any('Supply interruption on HG001-P3-GRD001' in f['statement'] for f in out['findings'])
    assert any('No islanding' in i['statement'] for i in out['cross_phase_impacts'])


def test_executable_recommendation_is_validated_first():
    out = ask('Is reservoir storage too low?', 'SCN-003', mode='grid_priority', step=10)
    executable = [a for a in out['recommended_actions'] if a['executable']]
    assert executable and executable[0]['validation']['feasible'] is True
    assert any(e['tool'] == 'evaluate_setpoints' for e in out['evidence_refs'])


def test_inspection_findings_are_hypotheses():
    out = ask('Show inspection defects', 'SCN-001')
    defects = [f for f in out['findings'] if f['statement'].startswith(('RGB image', 'thermal image'))]
    assert len(defects) == 8 and all(f['status'] == 'hypothesis' for f in defects)


def test_schema_rejects_uncited_findings_and_unvalidated_actions():
    out = ask('overview', 'SCN-001')
    bad = copy.deepcopy(out)
    bad['findings'][0]['evidence_refs'] = ['00000000-0000-4000-8000-000000000000']
    with pytest.raises(ValidationError):
        AiAssessment.model_validate(bad)
    with pytest.raises(ValidationError):
        Action.model_validate({'action': 'switch mode', 'rationale': '', 'requires_human_approval': True, 'executable': True, 'validation': None})
    with pytest.raises(ValidationError):
        Action.model_validate({'action': 'auto-run pumps', 'rationale': '', 'requires_human_approval': False, 'executable': False, 'validation': None})
