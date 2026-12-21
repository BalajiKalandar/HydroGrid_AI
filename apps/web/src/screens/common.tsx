import { useMemo, type ReactNode } from 'react';
import { useRun, useSteps } from '../api.ts';
import { useApp } from '../store.ts';
import { stepSeries } from '../lib/series.ts';
import { Empty } from '../components/ui.tsx';

/** Shared run data for all screens: one run, one selected hour, consistent across the app. */
export function useRunData() {
  const { runId, step } = useApp();
  const run = useRun(runId);
  const steps = useSteps(runId);
  const series = useMemo(() => (steps.data ? stepSeries(steps.data) : undefined), [steps.data]);
  const current = steps.data?.[Math.min(step, (steps.data?.length ?? 1) - 1)];
  return { run: run.data, steps: steps.data, series, current, step, loading: run.isLoading || steps.isLoading };
}

export function NeedsRun({ children }: { children: ReactNode }) {
  const { run, steps, loading } = useRunData();
  if (loading) return <Empty>Loading run…</Empty>;
  if (!run || !steps) return <Empty>No simulation run selected. Use <b>New run</b> to simulate a synthetic scenario.</Empty>;
  return <>{children}</>;
}
