import { create } from 'zustand';
import { AUDIO_DEFAULTS, sanitizeAudioPrefs, type AudioPrefsData } from './prefs.ts';

/**
 * Reactive audio status (A1). `enabled` is runtime only: every page load starts muted until an explicit user gesture.
 *  - muted: audio off (default);  loading: context starting;  enabled: running;  blocked: browser refused to start
 *    audio (retry from a click);  unsupported: no Web Audio in this browser.
 */
export type AudioStatus = 'muted' | 'loading' | 'enabled' | 'blocked' | 'unsupported';

export interface SpeechState { id: string; kind: 'answer' | 'announce' | 'narration'; paused: boolean }

interface Runtime {
  status: AudioStatus;
  loops: number;
  transients: number;
  queue: number;
  dropped: number;
  speaking: SpeechState | null;
  /** Speech availability: local voice present, only remote voices (consent needed), or none. */
  speech: 'local' | 'remote-only' | 'none' | 'unknown';
  spatial: 'off' | 'gis' | 'twin' | 'site' | 'flat';
  lastError?: string;
  set: (patch: Partial<Omit<Runtime, 'set'>>) => void;
}

export const useAudioRuntime = create<Runtime>(set => ({
  status: typeof window !== 'undefined' && !('AudioContext' in window || 'webkitAudioContext' in window) ? 'unsupported' : 'muted',
  loops: 0, transients: 0, queue: 0, dropped: 0, speaking: null, speech: 'unknown', spatial: 'off',
  set: patch => set(patch),
}));

const KEY = 'hydrogrid.audio';
function load(): AudioPrefsData {
  try { return sanitizeAudioPrefs(JSON.parse(localStorage.getItem(KEY) ?? 'null')); } catch { return sanitizeAudioPrefs(null); }
}

interface PrefsStore extends AudioPrefsData {
  update: (patch: Partial<AudioPrefsData>) => void;
  replace: (next: AudioPrefsData) => void;
  reset: () => void;
}

/** Persisted audio preferences (volumes, switches, voice). Never includes project content. */
export const useAudioPrefs = create<PrefsStore>(set => {
  const save = (d: AudioPrefsData) => { try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* storage full or blocked */ } };
  const pick = (s: PrefsStore): AudioPrefsData => sanitizeAudioPrefs(s);
  return {
    ...(typeof localStorage === 'undefined' ? AUDIO_DEFAULTS : load()),
    update: patch => set(s => { const next = sanitizeAudioPrefs({ ...pick(s), ...patch }); save(next); return next; }),
    replace: next => set(() => { const n = sanitizeAudioPrefs(next); save(n); return n; }),
    reset: () => set(() => { const n = sanitizeAudioPrefs(null); save(n); return n; }),
  };
});
export const audioPrefs = (): AudioPrefsData => sanitizeAudioPrefs(useAudioPrefs.getState());
