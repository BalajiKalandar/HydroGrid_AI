"""B8: the evaluation golden set runs in CI without an LLM. Floors are regression guards set below the values
measured on 2026-12-22 (recall@5 1.0, MRR 0.90 over 12 queries with bge-small-en-v1.5); they are not accuracy claims."""
import pytest

from app.ai.evaluation import CASES, evaluate_answers, evaluate_retrieval, index
from app.ai.knowledge import LocalKnowledge
from app.ai.provider import Settings


def test_every_answer_case_passes_deterministically():
    report = evaluate_answers(LocalKnowledge(index('hashing')), Settings())
    assert report['cases'] == len(CASES) and report['llm_calls'] == 0
    assert {r['id']: r['failures'] for r in report['rows'] if r['failures']} == {}


def test_semantic_retrieval_regression_floor():
    pytest.importorskip('fastembed')
    report = evaluate_retrieval(index('fastembed'))
    assert report['recall_at_k'] >= 0.9 and report['mrr'] >= 0.75
    assert report['superseded_excluded_by_default'] and report['superseded_returned_when_requested'] > 0
    assert report['superseded_labelled'] and report['offtopic_top_similarity'] < 0.55
