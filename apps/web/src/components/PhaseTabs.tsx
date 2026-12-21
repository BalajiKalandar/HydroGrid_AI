import { useState, type ReactNode } from 'react';
import { useApp } from '../store.ts';
import { useSteps } from '../api.ts';
import { reasonsForPhase, type PhaseId } from '../lib/reasons.ts';
import { istLabel } from '../lib/format.ts';
import { Badge, Card, Empty, Planned } from './ui.tsx';

const TABS = ['Monitoring', 'Inspection', 'Anomalies', 'Decision Support'] as const;
const EVENT_PHASE: Record<string, PhaseId> = { turbine_trip: 2, pump_trip: 4, grid_outage: 3, transformer_outage: 3, pipeline_leak: 4 };

/** The four common phase capabilities (spec 05). Only monitoring and rule-based decision support exist so far. */
export function PhaseTabs({ phase, title, monitoring }: { phase: PhaseId; title: string; monitoring: ReactNode }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Monitoring');
  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between">
        <h2 className="text-xl font-semibold text-slate-800">{title}</h2>
        <nav className="flex gap-1 rounded-lg bg-slate-100 p-1" role="tablist">
          {TABS.map(t => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
              className={`rounded-md px-3 py-1 text-sm ${tab === t ? 'bg-white font-medium text-slate-900 shadow-sm' : 'text-slate-600'}`}>{t}</button>
          ))}
        </nav>
      </div>
      {tab === 'Monitoring' && monitoring}
      {tab === 'Inspection' && <Planned milestone="M6">Inspection imagery and defect analysis for this phase are not implemented yet. No inspection data exists.</Planned>}
      {tab === 'Anomalies' && <Anomalies phase={phase} />}
      {tab === 'Decision Support' && <DecisionSupport phase={phase} />}
    </div>
  );
}

function Anomalies({ phase }: { phase: PhaseId }) {
  const { runId } = useApp();
  const steps = useSteps(runId);
  const windows = new Map<string, { first: string; last: string }>();
  for (const s of steps.data ?? []) {
    for (const e of s.active_events ?? []) {
      if (EVENT_PHASE[e.event_type] !== phase) continue;
      const key = `${e.event_type} · ${e.target_asset_code}`;
      const w = windows.get(key);
      windows.set(key, { first: w?.first ?? s.timestamp_utc, last: s.interval_end_utc });
    }
  }
  return (
    <div className="space-y-3">
      <Planned milestone="M6">Anomaly detection (thresholds, residuals, rolling statistics) is not implemented yet.</Planned>
      <Card title="Simulated physical events in this run (scenario ground truth, not detections)">
        {windows.size === 0 ? <Empty>No simulated events for this phase in the selected run.</Empty> : (
          <ul className="space-y-1 text-sm">
            {[...windows].map(([key, w]) => <li key={key}><Badge tone="red">{key}</Badge> <span className="text-slate-600">{istLabel(w.first)} → {istLabel(w.last)}</span></li>)}
          </ul>
        )}
      </Card>
    </div>
  );
}

function DecisionSupport({ phase }: { phase: PhaseId }) {
  const { runId, step } = useApp();
  const steps = useSteps(runId);
  const current = steps.data?.[step];
  const now = reasonsForPhase([...(current?.reasons ?? []), ...(current?.flags ?? [])], phase);
  const counts = new Map<string, { text: string; hours: number }>();
  for (const s of steps.data ?? []) {
    for (const r of reasonsForPhase([...s.reasons, ...s.flags], phase)) counts.set(r.code, { text: r.text, hours: (counts.get(r.code)?.hours ?? 0) + 1 });
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title={current ? `Engine decisions at ${istLabel(current.timestamp_utc)}` : 'Engine decisions'}>
        {now.length ? <ul className="list-disc space-y-1 pl-5 text-sm">{now.map(r => <li key={r.code}>{r.text}</li>)}</ul>
          : <Empty>No constraint or safety rule for this phase was active in this hour.</Empty>}
      </Card>
      <Card title="Across the run">
        {counts.size ? <ul className="space-y-1 text-sm">{[...counts].map(([code, c]) => <li key={code}><Badge>{c.hours} h</Badge> {c.text}</li>)}</ul>
          : <Empty>No rules for this phase fired during the run.</Empty>}
      </Card>
      <p className="text-xs text-slate-500 lg:col-span-2">Deterministic rule explanations from the simulation engine. AI-assisted recommendations are planned (M6) and will never actuate equipment.</p>
    </div>
  );
}
