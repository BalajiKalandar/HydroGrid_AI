"""Real LangGraph/LangChain execution with scripted chat transport; no paid provider calls."""
import copy
import json
from types import SimpleNamespace

import pytest

pytest.importorskip('langgraph', reason='Optional B1 AI dependencies are not installed')

from app.ai.orchestrator import Explanation, assess, structured_tools
from app.ai.provider import Settings, chat_model
from app.ai.tools import TOOL_NAMES, Tools
from app.contracts import AiAssessment
from test_assistant import evidence, result, T


class Model:
    def __init__(self, calls=(), invalid_citation=False, fail=False):
        self.calls, self.invalid, self.fail = list(calls), invalid_citation, fail
        self.messages = []

    def bind_tools(self, tools):
        assert {t.name for t in tools} == set(TOOL_NAMES)
        return self

    def with_structured_output(self, schema, method=None):
        assert schema is Explanation and method == 'json_schema'
        return self

    def invoke(self, messages):
        self.messages.extend(messages)
        if self.fail:
            raise TimeoutError('secret-api-key-must-not-escape')
        if len(self.messages) == 2:
            return SimpleNamespace(tool_calls=self.calls)
        payload = json.loads(messages[-1].content)
        return Explanation(summary='Synthetic run state was retrieved; engineering validation is available.',
                           evidence_refs=['invented'] if self.invalid else [payload['evidence'][0]['evidence_id']])


def call(model, settings=None):
    r = result('SCN-009')
    return assess('Explain the leak and balance', r['simulation_run_id'], 20, evidence(r), T,
                  settings=settings or Settings('anthropic', 'test-model'), model_factory=lambda _: model)


def test_real_graph_preserves_engineering_and_cites_tools():
    model = Model([{'name': 'get_active_anomalies', 'args': {}}])
    out = call(model)
    baseline = call(None, Settings())
    AiAssessment.model_validate(out)
    assert out['llm_used'] and out['provenance'] == 'ai_derived'
    assert out['assessment_id'] != baseline['assessment_id']
    assert out['findings'][:-1] == baseline['findings']
    for key in ('constraint_status', 'recommended_actions', 'probable_causes', 'confidence_level'):
        assert out[key] == baseline[key]
    content = '\n'.join(m.content for m in model.messages)
    assert 'active_events' not in content and 'leakage_m3' not in content
    assert len(model.messages) == 4


def test_forecast_tool_defaults_to_selected_step_not_run_end():
    out = call(Model([{'name': 'get_forecast', 'args': {}}]))
    forecast_refs = [e for e in out['evidence_refs'] if e['tool'] == 'get_forecast']
    assert out['llm_used'] and forecast_refs and all(e['args'] == {'step': 20} for e in forecast_refs)


@pytest.mark.parametrize('model', [Model(fail=True), Model(invalid_citation=True),
    Model([{'name': 'actuate_pump', 'args': {}}]),
    Model([{'name': 'get_system_state', 'args': {'step': 72}}]),
    Model([{'name': 'evaluate_setpoints', 'args': {'manual_pump_fraction': 2.0}}]),
    Model([{'name': 'get_forecast', 'args': {'secret': 'not-allowed'}}]),
    Model([{'name': 'get_forecast', 'args': {}}] * 5),
    Model([{'name': 'evaluate_setpoints', 'args': {}}] * 2)])
def test_failures_fall_back_without_secret_or_engineering_changes(model):
    out = call(model)
    baseline = call(None, Settings())
    assert not out['llm_used']
    assert out['findings'] == baseline['findings']
    assert out['recommended_actions'] == baseline['recommended_actions']
    assert 'secret-api-key' not in json.dumps(out)
    assert 'output rejected' in out['limitations'][-1]


def test_disabled_provider_never_constructs_model():
    r = result('SCN-001')
    out = assess('overview', r['simulation_run_id'], None, evidence(r), T, settings=Settings(),
                 model_factory=lambda _: pytest.fail('disabled provider constructed'))
    assert not out['llm_used']


def test_tools_are_non_mutating_and_validate_manual_limits():
    r = result('SCN-004')
    before = copy.deepcopy(r)
    ts = structured_tools(Tools(evidence(r), r['simulation_run_id']), 47)
    assert len(ts) == 12
    evaluate = next(t for t in ts if t.name == 'evaluate_setpoints')
    out = evaluate.invoke({'dispatch_mode': 'manual', 'manual_pump_fraction': 1.0})
    assert out['data']['feasible'] and out['data']['validation']['passed']
    assert r == before


def test_settings_validation_and_missing_credential(monkeypatch):
    monkeypatch.setenv('HG_LLM_PROVIDER', 'anthropic')
    monkeypatch.setenv('HG_LLM_MODEL', 'configured-model')
    monkeypatch.setenv('HG_LLM_TIMEOUT_SECONDS', '15')
    monkeypatch.delenv('ANTHROPIC_API_KEY', raising=False)
    settings = Settings.from_env()
    with pytest.raises(KeyError):
        chat_model(settings)
    monkeypatch.setenv('HG_LLM_TIMEOUT_SECONDS', '999')
    with pytest.raises(ValueError):
        Settings.from_env()


def test_anthropic_adapter_constructs_without_network(monkeypatch):
    monkeypatch.setenv('ANTHROPIC_API_KEY', 'unit-test-not-a-real-key')
    model = chat_model(Settings('anthropic', 'configured-model', 7))
    assert model.model == 'configured-model'
    assert model.max_retries == 0


def test_anthropic_tool_call_and_structured_response_protocol(monkeypatch):
    from anthropic.types import Message
    monkeypatch.setenv('ANTHROPIC_API_KEY', 'unit-test-not-a-real-key')
    model = chat_model(Settings('anthropic', 'configured-model'))
    requests = []

    def create(**kwargs):
        requests.append(kwargs)
        if len(requests) == 1:
            stop, content = 'tool_use', [{'type': 'tool_use', 'id': 'tool_test', 'name': 'get_active_anomalies', 'input': {}}]
        else:
            # Explanation uses native structured output, never forced tool choice (rejected by current models).
            assert 'tool_choice' not in kwargs
            assert kwargs['output_config']['format']['type'] == 'json_schema'
            payload = json.loads(kwargs['messages'][-1]['content'])
            stop, content = 'end_turn', [{'type': 'text', 'text': json.dumps({
                'summary': 'Synthetic observable state retrieved.',
                'evidence_refs': [payload['evidence'][0]['evidence_id']]})}]
        message = Message.model_validate({'id': 'msg_test', 'type': 'message', 'role': 'assistant',
            'model': 'configured-model', 'stop_reason': stop, 'stop_sequence': None,
            'usage': {'input_tokens': 100, 'output_tokens': 50}, 'content': content})
        return SimpleNamespace(parse=lambda: message)

    monkeypatch.setattr(model._client.messages, 'create', create)
    from app.ai.orchestrator import explain
    baseline = call(None, Settings())
    r = result('SCN-009')
    state = explain('Explain the leak and balance', baseline, evidence(r), model)
    assert state['explanation'].summary and len(requests) == 2
    assert len(requests[0]['tools']) == 12
    assert 'active_events' not in json.dumps(requests)


def test_route_preserves_assessment_contract(monkeypatch):
    from fastapi.testclient import TestClient
    import app.main as main
    r = result('SCN-009')
    monkeypatch.setattr(main, 'HttpEvidence', lambda *_, **__: evidence(r))
    monkeypatch.setenv('HG_LLM_PROVIDER', 'disabled')
    response = TestClient(main.app).post('/assistant/assess', json={
        'question': 'Explain the leak', 'simulation_run_id': r['simulation_run_id'], 'step_index': 20})
    assert response.status_code == 200
    AiAssessment.model_validate(response.json())
