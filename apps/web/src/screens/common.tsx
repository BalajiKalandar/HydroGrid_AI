import { useMemo, type ReactNode } from 'react';
import { useAcknowledgements, useAnomalies, useRun, useSteps } from '../api.ts';
import { useApp } from '../store.ts';
import { stepSeries } from '../lib/series.ts';
import { MODE_LABEL } from '../lib/format.ts';
import { MODE_COLOR } from '../lib/palette.ts';
import { Badge, Empty } from '../components/ui.tsx';
import { Download, FileText } from 'lucide-react';
import { openReport, reportHtml } from '../lib/runReport.ts';
import { download, kpisCsv, stepsCsv } from '../lib/exportRun.ts';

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
  const { run, steps } = useRunData();
  const anomalies = useAnomalies(run?.simulation_run_id);
  const acks = useAcknowledgements(run?.simulation_run_id);
  if (!run) return null;
  const name = `hydrogrid_${run.scenario_id}_${run.dispatch_mode}_${run.simulation_run_id.slice(0, 8)}`;
  const link = 'inline-flex items-center gap-1 rounded-md border border-line-strong px-2 py-0.5 text-xs text-ink-2 hover:border-accent hover:text-ink';
  return (
    <>
      <button className={link} title="Printable one-page run report (opens a new tab; print to PDF)" onClick={() => openReport(reportHtml({ ...run, tanks: tankSummary(steps) }, anomalies.data ?? [], new Date().toISOString().slice(0, 19), acks.data ?? []))}><FileText size={12} /> Report</button>
      {steps && <button className={link} title="Hourly engine records (CSV, synthetic, SI units)" onClick={() => download(`${name}_hourly.csv`, stepsCsv(run, steps as unknown as Record<string, unknown>[]))}><Download size={12} /> Hourly CSV</button>}
      <button className={link} title="Run KPIs (CSV)" onClick={() => download(`${name}_kpis.csv`, kpisCsv(run))}><Download size={12} /> KPIs CSV</button>
      <Badge tone="blue">{run.scenario_id} · {run.scenario_name}</Badge>
      <Badge><span className="h-1.5 w-1.5 rounded-full" style={{ background: MODE_COLOR[run.dispatch_mode] }} />{MODE_LABEL[run.dispatch_mode]}</Badge>
      <Badge tone="amber">calculated · synthetic</Badge>
    </>
  );
}

/** DR-002 tank summary for the report: lowest level and total release per service (empty before DR-002). */
function tankSummary(steps?: unknown[]) {
  const rows = (steps ?? []) as { service_storage?: Record<string, { end_m3: number; capacity_m3: number; release_m3: number }> }[];
  if (!rows.length || !rows[0].service_storage) return [];
  return Object.keys(rows[0].service_storage).map(service => ({
    service, capacity_m3: rows[0].service_storage![service].capacity_m3,
    lowest_m3: Math.min(...rows.map(r => r.service_storage?.[service]?.end_m3 ?? Infinity)),
    released_m3: rows.reduce((a, r) => a + (r.service_storage?.[service]?.release_m3 ?? 0), 0),
  }));
}
