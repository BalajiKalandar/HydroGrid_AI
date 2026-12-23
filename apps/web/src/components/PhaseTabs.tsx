import { useEffect, useState, type ReactNode } from 'react';
import { Activity, AlertTriangle, Camera, ClipboardCheck, ListChecks, type LucideIcon } from 'lucide-react';
import { useApp } from '../store.ts';
import { useAnomalies, useSteps } from '../api.ts';
import { reasonsForPhase, type PhaseId } from '../lib/reasons.ts';
import { activeAt } from '../lib/health.ts';
import { istLabel } from '../lib/format.ts';
import { PHASE_COLOR } from '../lib/palette.ts';
import { Badge, Card, Empty, PageHeader } from './ui.tsx';
import { AnomaliesPanel } from './AnomaliesPanel.tsx';
import { InspectionPanel } from './InspectionPanel.tsx';

const TABS: { id: 'Monitoring' | 'Inspection' | 'Anomalies' | 'Decision Support'; icon: LucideIcon }[] = [
  { id: 'Monitoring', icon: Activity }, { id: 'Inspection', icon: Camera }, { id: 'Anomalies', icon: AlertTriangle }, { id: 'Decision Support', icon: ClipboardCheck },
];

/** The four common phase capabilities (spec 05): monitoring, inspection, anomaly detection, decision support. */
export type ExtraTab = { id: string; icon: LucideIcon; render: () => ReactNode };

/** extra: phase-specific tabs after the common four (e.g. Phase 2 HydroFlow). */
export function PhaseTabs({ phase, title, monitoring, badges, extra = [] }: { phase: PhaseId; title: string; monitoring: ReactNode; badges?: ReactNode; extra?: ExtraTab[] }) {
  const want = useApp(s => s.phaseTab), clearPhaseTab = useApp(s => s.clearPhaseTab);
  const [tab, setTab] = useState<string>(() => (want && extra.some(x => x.id === want) ? want : 'Monitoring'));
  useEffect(() => {
    if (!want) return;
    if ([...TABS, ...extra].some(x => x.id === want)) setTab(want);
    clearPhaseTab();
  }, [want, extra, clearPhaseTab]);
  const { runId, step } = useApp();
  const anomalies = useAnomalies(runId);
  const active = activeAt((anomalies.data ?? []).filter(a => a.phase_id === phase), step).length;
  const [eyebrow, name] = title.split(' · ');
  return (
    <div className="space-y-4">
      <PageHeader eyebrow={eyebrow} title={name ?? title} accent={PHASE_COLOR[phase]}>{badges}</PageHeader>
      <nav className="flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]" role="tablist">
        {[...TABS, ...extra].map(({ id, icon: Icon }) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={`-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-[13px] font-medium transition-colors ${tab === id ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink-2'}`}>
            <Icon size={14} aria-hidden />{id}
            {id === 'Anomalies' && active > 0 && <span className="hg-pulse ml-1 rounded-full bg-crit px-1.5 text-[10px] font-bold text-white" aria-label={`${active} active`}>{active}</span>}
          </button>
        ))}
      </nav>
      {tab === 'Monitoring' && monitoring}
      {tab === 'Inspection' && <InspectionPanel phase={phase} />}
      {tab === 'Anomalies' && <AnomaliesPanel phase={phase} />}
      {tab === 'Decision Support' && <DecisionSupport phase={phase} />}
      {extra.map(x => tab === x.id && <div key={x.id}>{x.render()}</div>)}
    </div>
  );
}

function DecisionSupport({ phase }: { phase: PhaseId }) {
  const { runId, step, setStep } = useApp();
  const steps = useSteps(runId);
  const current = steps.data?.[step];
  const now = reasonsForPhase([...(current?.reasons ?? []), ...(current?.flags ?? [])], phase);
  const counts = new Map<string, { text: string; hours: number[] }>();
  for (const [i, s] of (steps.data ?? []).entries()) {
    for (const r of reasonsForPhase([...s.reasons, ...s.flags], phase)) {
      const entry = counts.get(r.code) ?? { text: r.text, hours: [] };
      entry.hours.push(i);
      counts.set(r.code, entry);
    }
  }
  const total = steps.data?.length ?? 0;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card icon={ListChecks} title={current ? `Engine decisions at ${istLabel(current.timestamp_utc)}` : 'Engine decisions'}>
        {now.length ? <ul className="space-y-2 text-sm">{now.map(r => (
          <li key={r.code} className="flex gap-2 rounded-md border border-line bg-panel-2 px-3 py-2 text-ink"><span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />{r.text}</li>
        ))}</ul> : <Empty>No constraint or safety rule for this phase was active in this hour.</Empty>}
      </Card>
      <Card icon={ClipboardCheck} title="Across the run" subtitle="Bars mark the hours each rule was active; click to jump there">
        {counts.size ? <ul className="space-y-3 text-sm">{[...counts].map(([code, c]) => (
          <li key={code}>
            <div className="mb-1 flex items-start justify-between gap-2"><span className="text-ink-2">{c.text}</span><Badge>{c.hours.length} h</Badge></div>
            <div className="flex h-2 gap-px" aria-hidden>
              {Array.from({ length: total }, (_, i) => (
                <span key={i} onClick={() => setStep(i)} className={`flex-1 cursor-pointer rounded-[1px] ${c.hours.includes(i) ? 'bg-accent' : 'bg-panel-3'} ${i === step ? 'outline outline-1 outline-ink' : ''}`} />
              ))}
            </div>
          </li>
        ))}</ul> : <Empty>No rules for this phase fired during the run.</Empty>}
      </Card>
      <p className="text-xs text-ink-3 lg:col-span-2">Deterministic rule explanations from the simulation engine. Recommendations are advisory and never actuate equipment.</p>
    </div>
  );
}
