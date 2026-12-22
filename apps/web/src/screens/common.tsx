import { useMemo, type ReactNode } from 'react';
import { useRun, useSteps } from '../api.ts';
import { useApp } from '../store.ts';
import { stepSeries } from '../lib/series.ts';
import { MODE_LABEL } from '../lib/format.ts';
import { MODE_COLOR } from '../lib/palette.ts';
import { Badge, Empty } from '../components/ui.tsx';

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

/** Scenario / mode / provenance badges shown in every screen header. */
export function RunBadges() {
  const { run } = useRunData();
  if (!run) return null;
  return (
    <>
      <Badge tone="blue">{run.scenario_id} · {run.scenario_name}</Badge>
      <Badge><span className="h-1.5 w-1.5 rounded-full" style={{ background: MODE_COLOR[run.dispatch_mode] }} />{MODE_LABEL[run.dispatch_mode]}</Badge>
      <Badge tone="amber">calculated · synthetic</Badge>
    </>
  );
}
