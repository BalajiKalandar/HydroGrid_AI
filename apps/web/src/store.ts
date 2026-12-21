import { create } from 'zustand';

export type ScreenId = 'overview' | 'watershed' | 'generation' | 'electrical' | 'water' | 'operations' | 'ai';

/** Shared UI state: every screen reads the same run, step and selected asset. */
interface AppState {
  screen: ScreenId;
  runId?: string;
  step: number;
  assetId?: string;
  playing: boolean;
  comparisonId?: string;
  setScreen: (screen: ScreenId) => void;
  setRun: (runId?: string) => void;
  setStep: (step: number) => void;
  setAsset: (assetId?: string) => void;
  setPlaying: (playing: boolean) => void;
  setComparison: (comparisonId?: string) => void;
}

export const useApp = create<AppState>(set => ({
  screen: 'overview',
  step: 0,
  playing: false,
  setScreen: screen => set({ screen }),
  setRun: runId => set({ runId, step: 0, playing: false }),
  setStep: step => set({ step }),
  setAsset: assetId => set({ assetId }),
  setPlaying: playing => set({ playing }),
  setComparison: comparisonId => set({ comparisonId }),
}));
