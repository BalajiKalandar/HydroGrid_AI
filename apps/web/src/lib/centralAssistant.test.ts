import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { answerAuthorship, KIND_BADGE, knowledgeStatusNote, splitRefs } from './centralAssistant.ts';

describe('central assistant helpers', () => {
  it('splits bracketed and parenthesised statement refs', () => {
    assert.deepEqual(splitRefs('[S1] Leak seen (H2). End'), [
      { text: '[S1]', ref: 'S1' }, { text: ' Leak seen ' }, { text: '(H2)', ref: 'H2' }, { text: '. End' }]);
    assert.deepEqual(splitRefs('no refs'), [{ text: 'no refs' }]);
  });
  it('marks recommendations as needing approval and labels authorship', () => {
    assert.equal(KIND_BADGE.recommendation.label, 'Needs approval');
    assert.equal(answerAuthorship({ llm_used: false, generated_by: 'central_deterministic_v1' }).label, 'Rules only');
    assert.equal(knowledgeStatusNote('current_approved'), undefined);
    assert.equal(knowledgeStatusNote('superseded'), 'superseded');
  });
});
