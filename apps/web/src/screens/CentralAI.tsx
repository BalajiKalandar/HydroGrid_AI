import { useRunState } from '../api.ts';
import { useApp } from '../store.ts';
import { Badge, Card, Empty, Planned } from '../components/ui.tsx';
import { describe } from '../lib/reasons.ts';
import { NeedsRun, useRunData } from './common.tsx';

const TOOLS = ['get_system_state', 'get_asset_state', 'get_sensor_history', 'get_active_anomalies', 'analyze_inspection', 'get_forecast',
  'trace_dependencies', 'compare_dispatch_modes', 'evaluate_setpoints', 'get_constraint_violations', 'get_water_energy_balance', 'get_operational_kpis'];
const AVAILABLE = new Set(['get_system_state', 'compare_dispatch_modes', 'get_water_energy_balance', 'get_operational_kpis']);

/** Central AI screen. No LLM is connected yet; this shows the validated evidence the orchestrator will read. */
export function CentralAI() {
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-semibold text-slate-800">Central AI</h2>
      <Planned milestone="M6">The LangGraph orchestrator and natural-language assistant are not implemented. Dashboards, rules and alerts already work without an LLM. The AI will read validated evidence only, cite it, and can never change simulation state or actuate equipment.</Planned>
      <Card title="Structured tools (spec 05)">
        <div className="flex flex-wrap gap-1">
          {TOOLS.map(t => <Badge key={t} tone={AVAILABLE.has(t) ? 'green' : 'slate'}>{t}{AVAILABLE.has(t) ? ' · data available via API' : ''}</Badge>)}
        </div>
      </Card>
      <NeedsRun><Evidence /></NeedsRun>
    </div>
  );
}

function Evidence() {
  const { runId, step } = useApp();
  const { run, current } = useRunData();
  const state = useRunState(runId, step);
  if (!run || !current) return null;
  const notes = [...current.reasons, ...current.flags].map(code => describe(code).text);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title={`Evidence preview · get_system_state (run ${run.simulation_run_id.slice(0, 8)}, hour ${step + 1})`}>
        {state.data ? <pre className="max-h-96 overflow-auto rounded-md bg-slate-900 p-3 text-xs text-slate-100">{JSON.stringify(state.data, null, 2)}</pre> : <Empty>Loading state…</Empty>}
      </Card>
      <div className="space-y-4">
        <Card title="Engine explanations this hour (deterministic)">
          {notes.length ? <ul className="list-disc space-y-1 pl-5 text-sm">{notes.map(n => <li key={n}>{n}</li>)}</ul> : <Empty>No rule fired this hour.</Empty>}
        </Card>
        <Card title="Model limitations the AI must disclose">
          <ul className="list-disc space-y-1 pl-5 text-xs text-slate-600">{run.limitations.map(l => <li key={l}>{l}</li>)}</ul>
        </Card>
      </div>
    </div>
  );
}
