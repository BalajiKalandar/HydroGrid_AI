import type { v1 } from '@hydrogrid/contracts';
import type { BadgeTone } from '../components/ui.tsx';

type Kind = v1.CentralAnswer['statements'][number]['kind'];

/** Statement-kind badges (BACKEND_API "B5–B7"): what each statement is, never more certain than its basis. */
export const KIND_BADGE: Record<Kind, { label: string; tone: BadgeTone; detail: string }> = {
  approved_knowledge: { label: 'Approved doc', tone: 'blue', detail: 'Quoted from an indexed project document' },
  simulated_observation: { label: 'Simulated', tone: 'cyan', detail: 'Observable simulated state at an hour (synthetic case)' },
  calculated_result: { label: 'Calculated', tone: 'green', detail: 'Engine sums, registry traversal or comparisons' },
  forecast: { label: 'Forecast', tone: 'violet', detail: 'Causal synthetic baseline; not realised' },
  detector_inference: { label: 'Detector', tone: 'amber', detail: 'Detector alarm: an inference, not ground truth' },
  llm_hypothesis: { label: 'AI hypothesis', tone: 'slate', detail: "The model's interpretation; cites the statements it rests on" },
  recommendation: { label: 'Needs approval', tone: 'red', detail: 'Deterministic rule proposal for human review; never actuated' },
};

/** Document status shown next to "Approved doc" when it is not the current approved version. */
export function knowledgeStatusNote(status: string | null): string | undefined {
  if (!status || status === 'current_approved') return undefined;
  return status.replace('_', ' ');
}

/** Split answer text into plain text and statement refs ([S1], (S3), H2) so refs can link to statements. */
export function splitRefs(text: string): { text: string; ref?: string }[] {
  const out: { text: string; ref?: string }[] = [];
  const re = /\[([SH]\d+)\]|\(([SH]\d+)\)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: m[0], ref: m[1] ?? m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** Who wrote the answer: rules only or an LLM over the cited evidence. */
export function answerAuthorship(a: Pick<v1.CentralAnswer, 'llm_used' | 'generated_by'>): { label: string; tone: BadgeTone; detail: string } {
  return a.llm_used
    ? { label: 'LLM-written · checked', tone: 'violet', detail: `${a.generated_by}: wording by the configured LLM, statements validated against evidence` }
    : { label: 'Rules only', tone: 'green', detail: `${a.generated_by}: deterministic answer, no LLM` };
}
