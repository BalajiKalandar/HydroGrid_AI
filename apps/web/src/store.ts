import { create } from 'zustand';

export type ScreenId = 'overview' | 'watershed' | 'generation' | 'electrical' | 'water' | 'operations' | 'ai';

/** Shared UI state: every screen reads the same run, step and selected asset. */
interface AppState {
  screen: ScreenId;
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
  takeQuestion: () => string | undefined;
}

export const useApp = create<AppState>((set, get) => ({
  screen: 'overview',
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
  takeQuestion: () => { const q = get().pendingQuestion; if (q) set({ pendingQuestion: undefined }); return q; },
}));
