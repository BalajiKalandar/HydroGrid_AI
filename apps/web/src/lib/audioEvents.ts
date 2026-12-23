/**
 * Audio integration point (U6/U7). Typed UI events that a future audio engine (milestones A0–A7, not yet authorised)
 * can subscribe to. There is NO playback here: with no registered sink, emitting an event does nothing.
 */
export type AiState = 'idle' | 'processing' | 'answered' | 'error' | 'unavailable';

export type AudioEvent =
  | { type: 'ui.navigate'; screen: string }
  | { type: 'ui.toggle'; control: string; on: boolean }
  | { type: 'scope.change'; project_id: string; version_id: string | null; run_id: string | null }
  | { type: 'timeline.step'; step: number; playing: boolean }
  | { type: 'timeline.play'; playing: boolean }
  /** Detector alarm at its detection hour (observable evidence only; never injected ground truth). */
  | { type: 'alarm.raised'; severity: 'minor' | 'moderate' | 'major' | 'critical'; asset_code: string; category: string }
  | { type: 'alarm.acknowledged'; anomaly_id: string }
  | { type: 'intro.stage'; stage: string }
  /** Presentation chapter change: narration hook for A0–A7 (no narration plays today). */
  | { type: 'presentation.chapter'; chapter: string; title: string }
  | { type: 'ai.state'; state: AiState }
  /** Read-aloud request for an assistant answer. Reserved for A0–A7: nothing speaks today. */
  | { type: 'speech.request'; answer_id: string; text: string };

export interface AudioSink { handle(event: AudioEvent): void }

const sinks = new Set<AudioSink>();

/** Register a sink (the future audio engine). Returns an unsubscribe function. */
export function registerAudioSink(sink: AudioSink): () => void {
  sinks.add(sink);
  return () => sinks.delete(sink);
}

/** True only when an audio engine has registered; UI uses it to enable audio-dependent controls. */
export const audioAvailable = () => sinks.size > 0;

export function emitAudio(event: AudioEvent): void {
  for (const s of sinks) {
    try { s.handle(event); } catch { /* an audio failure must never break the UI */ }
  }
}
