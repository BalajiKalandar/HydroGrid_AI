import { useState, type ReactNode } from 'react';
import { useApp } from '../store.ts';
import { useSteps } from '../api.ts';
import { reasonsForPhase, type PhaseId } from '../lib/reasons.ts';
import { istLabel } from '../lib/format.ts';
import { Badge, Card, Empty } from './ui.tsx';
import { AnomaliesPanel } from './AnomaliesPanel.tsx';
import { InspectionPanel } from './InspectionPanel.tsx';

const TABS = ['Monitoring', 'Inspection', 'Anomalies', 'Decision Support'] as const;

/** The four common phase capabilities (spec 05): monitoring, inspection, anomaly detection, decision support. */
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
      {tab === 'Inspection' && <InspectionPanel phase={phase} />}
      {tab === 'Anomalies' && <AnomaliesPanel phase={phase} />}
      {tab === 'Decision Support' && <DecisionSupport phase={phase} />}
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
