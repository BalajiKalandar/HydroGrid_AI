/**
 * Original transient patterns (A2, A4): alarm severities, escalation, recovery, notifications, intro cues and
 * previews. Pure data so tests can check that severities stay distinct and bounded. Soft envelopes, no continuous
 * sirens and no emergency-siren recordings.
 */
import type { Note } from './synth.ts';
import type { Severity } from '../audioEvents.ts';

export const ALARM: Record<Severity, Note[]> = {
  /** Single soft chime. */
  minor: [{ t: 0, d: 0.45, f: 880, g: 0.5 }],
  /** Two spaced warning pulses. */
  moderate: [{ t: 0, d: 0.22, f: 660, type: 'triangle' }, { t: 0.42, d: 0.22, f: 660, type: 'triangle' }],
  /** Three-note distinctive pattern. */
  major: [{ t: 0, d: 0.18, f: 740, type: 'square', g: 0.45 }, { t: 0.24, d: 0.18, f: 587, type: 'square', g: 0.45 }, { t: 0.48, d: 0.3, f: 740, type: 'square', g: 0.45 }],
  /** Controlled alternating pattern (repeated a bounded number of times while unacknowledged). */
  critical: [0, 1, 2, 3, 4, 5].map(i => ({ t: i * 0.19, d: 0.15, f: i % 2 ? 740 : 988, type: 'square' as OscillatorType, g: 0.5 })),
};

/** Category signatures appended after the severity pattern (never replacing it). */
export const SIGNATURE: Record<string, Note[]> = {
  leak: [{ t: 0, d: 0.25, f: 330, f2: 260, g: 0.6 }],
  electrical: [{ t: 0, d: 0.06, f: 1320, type: 'square', g: 0.3 }, { t: 0.09, d: 0.06, f: 1320, type: 'square', g: 0.3 }],
  equipment: [{ t: 0, d: 0.12, f: 392, type: 'triangle', g: 0.5 }],
};
export function signatureFor(category: string): Note[] {
  // Detector categories (contracts v1 anomalyCategory): leak, unit_unavailable_suspected, transformer_overload,
  // transformer_loading_warning, supply_interruption.
  if (category === 'leak' || category === 'supply_interruption') return SIGNATURE.leak;
  if (category.startsWith('transformer_')) return SIGNATURE.electrical;
  if (category === 'unit_unavailable_suspected') return SIGNATURE.equipment;
  return [];
}

export const ESCALATION: Note[] = [{ t: 0, d: 0.14, f: 587, type: 'triangle' }, { t: 0.16, d: 0.14, f: 740, type: 'triangle' }, { t: 0.32, d: 0.2, f: 988, type: 'triangle' }];
/** Two ascending tones: verified recovery only. */
export const RECOVERY: Note[] = [{ t: 0, d: 0.22, f: 523 }, { t: 0.26, d: 0.34, f: 784 }];

export const NOTIFY = {
  success: [{ t: 0, d: 0.16, f: 660, g: 0.6 }, { t: 0.15, d: 0.24, f: 880, g: 0.6 }] as Note[],
  failure: [{ t: 0, d: 0.18, f: 440, type: 'triangle' as OscillatorType, g: 0.6 }, { t: 0.2, d: 0.28, f: 330, type: 'triangle' as OscillatorType, g: 0.6 }],
  neutral: [{ t: 0, d: 0.14, f: 740, g: 0.45 }] as Note[],
};

/** Closed-loop intro cues: one soft note per stage of the loop (P1 → P4), rising around the cycle. */
export const INTRO: Record<string, Note[]> = {
  store: [{ t: 0, d: 0.9, f: 392, g: 0.35 }], generate: [{ t: 0, d: 0.9, f: 494, g: 0.35 }],
  transmit: [{ t: 0, d: 0.9, f: 587, g: 0.35 }], supply: [{ t: 0, d: 0.9, f: 659, g: 0.35 }],
  ready: [{ t: 0, d: 0.5, f: 523, g: 0.3 }, { t: 0.18, d: 0.5, f: 659, g: 0.3 }, { t: 0.36, d: 0.9, f: 784, g: 0.3 }],
};

/** Preview ("test") patterns are prefixed with a short double tick so they are never mistaken for a real alarm. */
export const PREVIEW_TICK: Note[] = [{ t: 0, d: 0.04, f: 2000, g: 0.25 }, { t: 0.08, d: 0.04, f: 2000, g: 0.25 }];
export const shift = (notes: Note[], by: number): Note[] => notes.map(n => ({ ...n, t: n.t + by }));
export const duration = (notes: Note[]) => notes.reduce((m, n) => Math.max(m, n.t + n.d), 0);
