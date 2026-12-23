import { create } from 'zustand';

export type ScreenId = 'overview' | 'watershed' | 'generation' | 'electrical' | 'water' | 'explorer' | 'operations' | 'ai'
  | 'projects' | 'workspace' | 'validation' | 'twin' | 'jobs';

/** Built-in HG-001 project and its single version (migration 0010). */
export const BUILTIN_PROJECT = '6f1c9d2e-0001-5000-8000-000000000001';
export const BUILTIN_VERSION = '6f1c9d2e-0001-5000-8000-0000000000a1';
const SCOPE_KEY = 'hydrogrid.scope';
function savedScope(): { projectId: string; versionId?: string } {
  try {
    const v = JSON.parse(localStorage.getItem(SCOPE_KEY) ?? 'null') as { projectId?: string; versionId?: string } | null;
    if (v?.projectId) return { projectId: v.projectId, versionId: v.versionId };
  } catch { /* ignore corrupt storage */ }
  return { projectId: BUILTIN_PROJECT, versionId: BUILTIN_VERSION };
}

/** Shared UI state: every screen reads the same run, step and selected asset. */
interface AppState {
  screen: ScreenId;
  /** Active project and frozen twin version: every operational screen, run list and AI question is scoped to them. */
  projectId: string;
  versionId?: string;
  setScope: (projectId: string, versionId?: string) => void;
  runId?: string;
  step: number;
  assetId?: string;
  playing: boolean;
  /** Playback speed multiplier (1 = one simulated hour per 600 ms). */
  speed: number;
  comparisonId?: string;
  navCollapsed: boolean;
  setScreen: (screen: ScreenId) => void;
  setRun: (runId?: string) => void;
  setStep: (step: number) => void;
  setAsset: (assetId?: string) => void;
  setPlaying: (playing: boolean) => void;
  setSpeed: (speed: number) => void;
  setComparison: (comparisonId?: string) => void;
  toggleNav: () => void;
  /** Question handed to Central AI from another screen ("Ask Central AI"); the conversation consumes it once. */
  pendingQuestion?: string;
  askAi: (question: string) => void;
  /** U6: last issued forecast (run + cutoff hour), drawn as the forecast boundary on the timeline. */
  forecastMark?: { runId: string; asOf: number; horizon: number };
}

export const useApp = create<AppState>(set => ({
  screen: 'overview',
  ...savedScope(),
  // Switching project or version drops every piece of state that belongs to the previous twin.
  setScope: (projectId, versionId) => set(s => {
    if (s.projectId === projectId && s.versionId === versionId) return {};
    localStorage.setItem(SCOPE_KEY, JSON.stringify({ projectId, versionId }));
    return { projectId, versionId, runId: undefined, step: 0, assetId: undefined, playing: false, comparisonId: undefined, pendingQuestion: undefined, forecastMark: undefined };
  }),
  step: 0,
  playing: false,
  speed: 1,
  navCollapsed: false,
  setScreen: screen => set({ screen }),
  setRun: runId => set({ runId, step: 0, playing: false }),
  setStep: step => set({ step: Math.max(0, step) }),
  setAsset: assetId => set({ assetId }),
  setPlaying: playing => set({ playing }),
  setSpeed: speed => set({ speed }),
  setComparison: comparisonId => set({ comparisonId }),
  toggleNav: () => set(s => ({ navCollapsed: !s.navCollapsed })),
  askAi: question => set({ pendingQuestion: question, screen: 'ai' }),
}));
