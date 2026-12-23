import { useEffect } from 'react';
import { emitAudio, type AiState } from '../lib/audioEvents.ts';
import { useReducedMotion } from '../lib/visibility.ts';

const LABEL: Record<AiState, string> = {
  idle: 'Ready', processing: 'Gathering evidence…', answered: 'Answer received', speaking: 'Reading answer aloud', error: 'Request failed', unavailable: 'Assistant unavailable',
};
const HUE: Record<AiState, [string, string]> = {
  idle: ['#22d3ee', '#6366f1'], processing: ['#38bdf8', '#a855f7'], speaking: ['#8ea2ff', '#d38cf5'], answered: ['#34d399', '#22d3ee'], error: ['#f43f5e', '#f59e0b'], unavailable: ['#64748b', '#334155'],
};

/**
 * Central AI orb. It shows only states the client actually observes: idle, a request in flight, an answer just returned,
 * a failed request, the assistant service not ready, or speaking (only while the speech engine reports an utterance in progress).
 */
export function AiOrb({ state, size = 96 }: { state: AiState; size?: number }) {
  const reduced = useReducedMotion();
  useEffect(() => { emitAudio({ type: 'ai.state', state }); }, [state]);
  const [a, b] = HUE[state];
  const anim = reduced ? '' : state === 'processing' ? 'animate-[spin_2.4s_linear_infinite]' : state === 'idle' || state === 'speaking' ? 'hg-orb-breathe' : '';
  return (
    <div className="flex items-center gap-4" role="status" aria-live="polite" aria-label={`Assistant state: ${LABEL[state]}`}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <div className="absolute inset-0 rounded-full blur-xl" style={{ background: `radial-gradient(circle, ${a}66, transparent 70%)` }} />
        <div className={`absolute inset-[8%] rounded-full ${anim}`} style={{ background: `conic-gradient(from 0deg, ${a}, ${b}, ${a})`, opacity: 0.9 }} />
        <div className="absolute inset-[16%] rounded-full" style={{ background: `radial-gradient(circle at 35% 30%, #ffffffcc, ${a} 35%, ${b} 75%, #020617)` }} />
        {state === 'answered' && !reduced && <div className="hg-orb-ripple absolute inset-0 rounded-full border-2" style={{ borderColor: a }} />}
      </div>
      <div>
        <div className="font-display text-sm font-semibold text-ink">{LABEL[state]}</div>
        <div className="text-[11px] text-ink-3">{state === 'processing' ? 'Waiting for the server; stages are listed with the answer' : state === 'speaking' ? 'Speech from the browser voice; stop it from the answer or the audio menu' : 'Orb reflects request state only, not confidence'}</div>
      </div>
    </div>
  );
}
