import type { v1 } from '@hydrogrid/contracts';

/** Who wrote the answer: deterministic rules, an LLM-augmented summary, or rules after an LLM fallback (spec 05, B1). */
export function authorship(a: Pick<v1.AiAssessment, 'llm_used' | 'generated_by' | 'provenance' | 'limitations'>) {
  if (a.llm_used) return { label: 'LLM explanation', tone: 'violet' as const, detail: `${a.generated_by} · ${a.provenance.replace('_', ' ')}` };
  const fellBack = a.limitations.some(l => /LLM unavailable|output rejected/i.test(l));
  return fellBack
    ? { label: 'rules · LLM fallback', tone: 'amber' as const, detail: `${a.generated_by} · LLM unavailable or rejected; deterministic answer` }
    : { label: 'deterministic rules', tone: 'blue' as const, detail: `${a.generated_by} · ${a.provenance}` };
}
