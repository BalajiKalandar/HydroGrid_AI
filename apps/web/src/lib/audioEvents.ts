/**
 * Audio event bus (U6/U7, extended additively in A0). Typed application events that the Intelligent Audio engine
 * (lib/audio/) subscribes to. Producers never play sound themselves: with no registered sink, emitting does nothing.
 * Payloads stay minimal: ids, severities and counts, never tokens or private project text (except `speech.request`,
 * which carries the answer the user explicitly asked to hear).
 */
import { useSyncExternalStore } from 'react';
import type { StepOrigin } from '../store.ts';
import type { AcousticSnapshot } from './audio/snapshot.ts';

export type { AcousticSnapshot };
export type AiState = 'idle' | 'processing' | 'answered' | 'speaking' | 'error' | 'unavailable';
export type Severity = 'minor' | 'moderate' | 'major' | 'critical';
export const SEVERITY_RANK: Record<Severity, number> = { minor: 1, moderate: 2, major: 3, critical: 4 };

/** Detector alarm fields the audio engine needs (taken from the run's anomaly records, never injected truth). */
export interface AlarmRef {
  anomaly_id: string; run_id: string; severity: Severity; asset_code: string; category: string; phase_id: number;
  detected_step: number; end_step: number;
  /** Acknowledged (confirmed by the API) before it sounded: plays once, never repeats. */
  acknowledged?: boolean;
}

export type JobOutcome = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export type AudioEvent =
  | { type: 'ui.navigate'; screen: string }
  | { type: 'ui.toggle'; control: string; on: boolean }
  | { type: 'scope.change'; project_id: string; version_id: string | null; run_id: string | null }
  /** Step change with its origin and playback session (A0): only `playback` may sound alarms. */
  | { type: 'timeline.step'; step: number; playing: boolean; origin?: StepOrigin; session?: number }
  | { type: 'timeline.play'; playing: boolean }
  /** Detector alarm crossed by forward playback at its detection hour (observable evidence only). */
  | { type: 'alarm.raised'; severity: Severity; asset_code: string; category: string; anomaly_id?: string; alarm?: AlarmRef; coalesced?: number }
  /** Same asset and category, higher detected severity than already announced this session. */
  | { type: 'alarm.escalated'; alarm: AlarmRef; from: Severity }
  /** Playback crossed the hour after the detector's own end_step for an alarm announced this session. */
  | { type: 'alarm.recovered'; alarm: AlarmRef }
  /** Emitted only after the acknowledgement API call succeeded. */
  | { type: 'alarm.acknowledged'; anomaly_id: string }
  | { type: 'intro.stage'; stage: string }
  | { type: 'presentation.chapter'; chapter: string; title: string; narration?: string }
  | { type: 'presentation.exit' }
  | { type: 'ai.state'; state: AiState }
  /** Read-aloud request for an assistant answer the user selected. */
  | { type: 'speech.request'; answer_id: string; text: string }
  | { type: 'speech.stop' }
  | { type: 'state.snapshot'; snapshot: AcousticSnapshot | null; playing: boolean }
  /** Confirmed job state transition (from the job API, not a button click). */
  | { type: 'job.status'; job_id: string; kind: string; status: JobOutcome }
  /** Confirmed Project Studio action result (upload, validation, assumptions, freeze). */
  | { type: 'project.action'; action: string; outcome: 'success' | 'failure' | 'rejected' }
  | { type: 'session.end' };

export interface AudioSink { handle(event: AudioEvent): void }

const sinks = new Set<AudioSink>();
const listeners = new Set<() => void>();
const notify = () => { for (const l of listeners) l(); };

/** Register a sink (the audio engine). Returns an unsubscribe function. */
export function registerAudioSink(sink: AudioSink): () => void {
  sinks.add(sink); notify();
  return () => { sinks.delete(sink); notify(); };
}

/** True when an audio engine has registered (not proof of audible output: see lib/audio/runtime.ts status). */
export const audioAvailable = () => sinks.size > 0;
/** Reactive form of audioAvailable for React components. */
export function useAudioAvailable() {
  return useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l); }; }, audioAvailable, () => false);
}

export function emitAudio(event: AudioEvent): void {
  for (const s of sinks) {
    try { s.handle(event); } catch { /* an audio failure must never break the UI */ }
  }
}
