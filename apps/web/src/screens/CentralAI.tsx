import { useState } from 'react';
import type { v1 } from '@hydrogrid/contracts';
import { errorText, useAssess, useAssessments } from '../api.ts';
import { useApp } from '../store.ts';
import { Badge, Card, Empty, PageHeader } from '../components/ui.tsx';
import { BookOpen, History as HistoryIcon, MessageSquareText, ShieldCheck, Wrench } from 'lucide-react';
import { istLabel } from '../lib/format.ts';
import { authorship } from '../lib/assistant.ts';
import { NeedsRun, useRunData } from './common.tsx';

const EXAMPLES = ['Are we losing water anywhere?', 'Why is pump 1 not running?', 'Was there a grid outage or overload?',
  'Compare the dispatch modes for this run', 'Forecast the next 24 hours', 'Is reservoir storage too low?', 'Show inspection defects', 'Give me an overview'];
const TOOLS = ['get_system_state', 'get_asset_state', 'get_sensor_history', 'get_active_anomalies', 'analyze_inspection', 'get_forecast',
  'trace_dependencies', 'compare_dispatch_modes', 'evaluate_setpoints', 'get_constraint_violations', 'get_water_energy_balance', 'get_operational_kpis'];
const CONFIDENCE_TONE = { high: 'green', medium: 'amber', low: 'red' } as const;

/** Central AI: deterministic (no-LLM) assistant over validated evidence. Advisory only; never actuates. */
export function CentralAI() {
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Control room" title="Central AI"><Badge tone="blue">evidence assistant · LLM optional</Badge><Badge tone="amber">advisory only · no actuation</Badge></PageHeader>
      <NeedsRun><Assistant /></NeedsRun>
    </div>
  );
}

function Assistant() {
  const { runId, step } = useApp();
  const { run } = useRunData();
  const ask = useAssess();
  const history = useAssessments(runId);
  const [question, setQuestion] = useState(EXAMPLES[0]);
  const [shown, setShown] = useState<v1.AiAssessment>();
  const submit = async (q: string) => {
    if (!runId || !q.trim()) return;
    setQuestion(q);
    setShown(await ask.mutateAsync({ question: q.trim(), simulation_run_id: runId, step_index: step }));
  };
  const current = shown?.simulation_run_id === runId ? shown : undefined;
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
      <div className="space-y-4">
        <Card icon={MessageSquareText} title={`Ask about ${run?.scenario_id} · ${run?.dispatch_mode} · hour ${step + 1}`}>
          <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void submit(question); }}>
            <input className="flex-1 px-3 py-2 text-sm" value={question} onChange={e => setQuestion(e.target.value)}
              maxLength={2000} aria-label="Question" />
            <button className="rounded-md bg-accent-strong px-4 py-2 text-sm font-medium text-white hover:bg-sky-400 disabled:opacity-40" disabled={ask.isPending || !question.trim()}>
              {ask.isPending ? 'Assessing…' : 'Ask'}
            </button>
          </form>
          <div className="mt-2 flex flex-wrap gap-1">
            {EXAMPLES.map(q => <button key={q} className="rounded-full border border-line-strong bg-panel-2 px-2.5 py-1 text-xs text-ink-2 hover:border-accent hover:text-ink" onClick={() => void submit(q)}>{q}</button>)}
          </div>
          {ask.isError && <p className="mt-2 text-sm text-red-300">{errorText(ask.error)}</p>}
        </Card>
        {current ? <AssessmentView a={current} /> : <Empty>Ask a question. Answers cite the evidence they were built from; nothing is actuated.</Empty>}
      </div>
      <div className="space-y-4">
        <Card icon={Wrench} title="Evidence tools (spec 05)">
          <div className="flex flex-wrap gap-1">{TOOLS.map(t => <Badge key={t} tone="green">{t}</Badge>)}</div>
          <p className="mt-2 text-xs text-ink-3">The deterministic rules always run first. When the server has an LLM configured it may add a summary that must cite this
            evidence; if the model is unavailable or its output fails validation, the deterministic answer is returned unchanged. Tools read persisted, validated evidence. Ground truth an operator cannot observe (injected events, leak volumes) is removed before the assistant sees it.</p>
        </Card>
        <Card icon={HistoryIcon} title="Earlier assessments for this run">
          {history.data?.length ? (
            <ul className="space-y-1 text-sm">{history.data.map(h => (
              <li key={h.assessment_id}><button className="text-left hover:underline" onClick={() => { setShown(h); setQuestion(h.question); }}>
                {h.question} <span className="text-xs text-ink-3">· hour {h.step_index + 1} · {h.llm_used ? 'LLM' : 'rules'}</span></button></li>
            ))}</ul>
          ) : <Empty>None yet.</Empty>}
        </Card>
      </div>
    </div>
  );
}

function AssessmentView({ a }: { a: v1.AiAssessment }) {
  const short = (id: string) => `E${a.evidence_refs.findIndex(e => e.evidence_id === id) + 1}`;
  return (
    <div className="space-y-4">
      <Card icon={ShieldCheck} title="Assessment" actions={<div className="flex gap-1"><Badge tone={CONFIDENCE_TONE[a.confidence_level]}>confidence {a.confidence_level}</Badge><Authorship a={a} /></div>}>
        <p className="text-sm font-medium text-ink">{a.summary}</p>
        {a.llm_used && <p className="mt-1 text-xs text-violet-300">LLM summary: an unverified interpretation of the cited evidence. Deterministic findings below are unchanged.</p>}
        <p className="mt-1 text-xs text-ink-3">Hour {a.step_index + 1} · intents: {a.intents.join(', ')} · {istLabel(a.created_at_utc)} · {String(a.constraint_status.actuation ?? '')}</p>
      </Card>
      <Card title={`Findings (${a.findings.length})`}>
        {a.findings.length ? <ul className="space-y-2 text-sm">{a.findings.map(f => (
          <li key={f.finding_id}><Badge tone={f.status === 'confirmed' ? 'green' : 'amber'}>{f.status}</Badge> {f.statement}{' '}
            <span className="text-xs text-ink-3">[{f.evidence_refs.map(short).join(', ')}]</span></li>
        ))}</ul> : <Empty>No findings.</Empty>}
      </Card>
      {(a.probable_causes.length > 0 || a.cross_phase_impacts.length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Probable causes">
            <ul className="space-y-1 text-sm">{a.probable_causes.map((c, i) => (
              <li key={i}><Badge tone={c.status === 'confirmed' ? 'green' : 'amber'}>{String(c.status)}</Badge> {String(c.cause)} <span className="text-xs text-ink-3">— {String(c.basis ?? '')}</span></li>
            ))}</ul>
          </Card>
          <Card title="Cross-phase impacts">
            <ul className="list-disc space-y-1 pl-5 text-sm">{a.cross_phase_impacts.map((c, i) => <li key={i}>{String(c.statement)}</li>)}</ul>
          </Card>
        </div>
      )}
      {a.recommended_actions.length > 0 && (
        <Card title="Recommended actions (advisory)">
          <ul className="space-y-2 text-sm">{a.recommended_actions.map((x, i) => (
            <li key={i}><Badge tone="amber">requires human approval</Badge>{x.executable && <> <Badge tone="blue">validated by evaluate_setpoints</Badge></>} {x.action}
              <span className="text-xs text-ink-3"> — {x.rationale}{x.validation ? ` · ${String(x.validation.summary ?? '')}` : ''}</span></li>
          ))}</ul>
        </Card>
      )}
      <Card icon={BookOpen} title={`Evidence (${a.evidence_refs.length})`}>
        <ol className="space-y-1 text-xs">{a.evidence_refs.map((e, i) => (
          <li key={e.evidence_id}><span className="font-semibold">E{i + 1}</span> <span className="font-mono">{e.tool}</span>({Object.entries(e.args).map(([k, v]) => `${k}=${v}`).join(', ')}) — {e.summary}
            <span className="text-ink-3"> · {e.evidence_id.slice(0, 8)} · {istLabel(e.retrieved_at_utc)}</span></li>
        ))}</ol>
      </Card>
      <Card title="Limitations"><ul className="list-disc space-y-1 pl-5 text-xs text-ink-2">{a.limitations.map(l => <li key={l}>{l}</li>)}</ul></Card>
    </div>
  );
}

function Authorship({ a }: { a: v1.AiAssessment }) {
  const w = authorship(a);
  return <Badge tone={w.tone} title={w.detail}>{w.label}</Badge>;
}
