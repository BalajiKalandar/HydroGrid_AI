import { useEffect, useState } from 'react';
import { AiOrb } from '../components/AiOrb.tsx';
import { emitAudio, useAudioAvailable, type AiState } from '../lib/audioEvents.ts';
import { getAudioManager } from '../lib/audio/manager.ts';
import { useAudioPrefs, useAudioRuntime } from '../lib/audio/runtime.ts';
import type { ScreenId } from '../store.ts';
import type { v1 } from '@hydrogrid/contracts';
import { errorText, useSourceIds, useAsk, useAssess, useAssessments, useAssets, useConversation, useKnowledgeSearch, useReady } from '../api.ts';
import { useApp } from '../store.ts';
import { Badge, Card, Empty, PageHeader } from '../components/ui.tsx';
import { BookOpen, Check, Clock, Copy, Download, History as HistoryIcon, Library, MapPin, MessageSquareText, Pause, Play, RotateCcw, Search, ShieldCheck, Square, Volume2, Wrench } from 'lucide-react';
const useAudioPrefsSnapshot = () => useAudioPrefs.getState();
import { istLabel } from '../lib/format.ts';
import { authorship } from '../lib/assistant.ts';
import { answerAuthorship, KIND_BADGE, knowledgeStatusNote, splitRefs } from '../lib/centralAssistant.ts';
import { NeedsRun, useRunData } from './common.tsx';

const EXAMPLES = ['Are we losing water anywhere?', 'Why is pump 1 not running?', 'Was there a grid outage or overload?',
  'Compare the dispatch modes for this run', 'Forecast the next 24 hours', 'Is reservoir storage too low?', 'Show inspection defects', 'Give me an overview'];
const TOOLS = ['get_system_state', 'get_asset_state', 'get_sensor_history', 'get_active_anomalies', 'analyze_inspection', 'get_forecast',
  'trace_dependencies', 'compare_dispatch_modes', 'evaluate_setpoints', 'get_constraint_violations', 'get_water_energy_balance', 'get_operational_kpis'];
const CONFIDENCE_TONE = { high: 'green', medium: 'amber', low: 'red' } as const;

/** Central AI: conversational assistant (B5–B7) over evidence and approved documents. Advisory only; never actuates. */
export function CentralAI() {
  const [tab, setTab] = useState<'chat' | 'assess'>('chat');
  const projectId = useApp(s => s.projectId);
  const ready = useReady();
  const llm = ready.data?.assistant;
  const tabClass = (t: string) => `rounded-md px-3 py-1.5 text-sm ${tab === t ? 'bg-panel-2 text-ink border border-accent' : 'text-ink-3 border border-line hover:text-ink'}`;
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Control room" title="Central AI">
        <Badge tone={llm?.llm_enabled ? 'violet' : 'green'} title={llm?.llm_enabled ? `LLM provider ${llm.provider}` : 'No LLM configured: deterministic answers'}>
          {llm == null ? 'assistant status unknown' : llm.llm_enabled ? `LLM: ${llm.model}` : 'rules only (no LLM)'}</Badge>
        <Badge tone="amber">advisory only · no actuation</Badge>
      </PageHeader>
      <div className="flex gap-2">
        <button className={tabClass('chat')} onClick={() => setTab('chat')}>Conversation</button>
        <button className={tabClass('assess')} onClick={() => setTab('assess')}>Run assessment (classic)</button>
      </div>
      {tab === 'chat' ? <Conversation key={projectId} /> : <NeedsRun><Assistant /></NeedsRun>}
    </div>
  );
}

const CHAT_EXAMPLES = ['Give me an overview of this run', 'Are we losing water anywhere?', 'Why is pump 1 not running?',
  'What happens to water supply during a grid outage?', 'Which documents define reservoir operating limits?', 'What should the operator check next?'];
const CONVERSATION_KEY = 'hg.central.conversation';

function Conversation() {
  const { runId, step, assetId, projectId } = useApp();
  // One stored conversation per project: a conversation is bound to the project it started in.
  const convKey = `${CONVERSATION_KEY}.${projectId}`;
  const sourceIds = useSourceIds();
  const assets = useAssets();
  const feature = assets.data?.features.find(f => f.id === assetId);
  const [conversationId, setConversationId] = useState<string | undefined>(() => localStorage.getItem(convKey) ?? undefined);
  const restored = useConversation(conversationId);
  const [turns, setTurns] = useState<v1.CentralAnswer[]>([]);
  const [question, setQuestion] = useState('');
  const [asOf, setAsOf] = useState(false);
  const ask = useAsk();
  useEffect(() => { if (restored.data) setTurns(restored.data.turns); }, [restored.data]);
  // "Ask Central AI" from an asset panel or alarm: ask once, with the context that screen selected.
  // Plain state + setState only (no store functions), so a hot-reloaded or older store instance cannot break this screen.
  useEffect(() => {
    const q = useApp.getState().pendingQuestion;
    if (!q) return;
    useApp.setState({ pendingQuestion: undefined });
    void submit(q);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (restored.isError) { localStorage.removeItem(convKey); setConversationId(undefined); } }, [restored.isError]);
  const context = {
    simulation_run_id: runId ?? null, step_index: runId ? step : null, as_of_step: runId && asOf ? step : null,
    asset_code: feature?.properties.asset_code ?? null,
    phase: feature ? (`P${feature.properties.phase_id}` as 'P1' | 'P2' | 'P3' | 'P4') : null,
  };
  const submit = async (q: string) => {
    if (!q.trim() || ask.isPending) return;
    setQuestion('');
    const a = await ask.mutateAsync({ question: q.trim(), conversation_id: conversationId, context }).catch(() => undefined);
    if (!a) { setQuestion(q); return; }
    if (a.conversation_id !== conversationId) { setConversationId(a.conversation_id); localStorage.setItem(convKey, a.conversation_id); }
    setTurns(t => [...t, a]);
  };
  const reset = () => { localStorage.removeItem(convKey); setConversationId(undefined); setTurns([]); };
  const ready = useReady();
  const [justAnswered, setJustAnswered] = useState(false);
  useEffect(() => { if (!ask.isSuccess) return; setJustAnswered(true); const t = setTimeout(() => setJustAnswered(false), 2500); return () => clearTimeout(t); }, [ask.isSuccess, ask.data]);
  const reading = useAudioRuntime(s => s.speaking?.kind === 'answer');
  const orb: AiState = ask.isPending ? 'processing' : ask.isError ? 'error' : ready.isError ? 'unavailable' : reading ? 'speaking' : justAnswered ? 'answered' : 'idle';
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
      <div className="space-y-4">
        <div className="glass flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line p-4">
          <AiOrb state={orb} size={72} />
          <div className="flex flex-wrap gap-1.5 text-[11px]" aria-label="Active context">
            <span className="rounded-full border border-line-strong bg-panel-2 px-2 py-0.5 text-ink-2">{runId ? `run ${runId.slice(0, 8)}` : 'no run · documents only'}</span>
            {runId && <span className="rounded-full border border-line-strong bg-panel-2 px-2 py-0.5 text-ink-2">hour {step + 1}{asOf ? ' · as-of (no later data)' : ''}</span>}
            {context.asset_code && <span className="rounded-full border border-accent/50 bg-accent/10 px-2 py-0.5 text-accent">{sourceIds[context.asset_code] ?? context.asset_code}</span>}
            {context.phase && <span className="rounded-full border border-line-strong bg-panel-2 px-2 py-0.5 text-ink-2">{context.phase}</span>}
            <span className="rounded-full border border-line-strong bg-panel-2 px-2 py-0.5 text-ink-2">{turns.length} turn{turns.length === 1 ? '' : 's'} in this conversation</span>
          </div>
        </div>
        <Card icon={MessageSquareText} title="Ask the central assistant"
          subtitle={runId ? `Context: selected run · hour ${step + 1}${context.asset_code ? ` · ${sourceIds[context.asset_code] ?? context.asset_code}` : ''}` : 'No run selected: engineering-document questions only'}
          actions={<button className="flex items-center gap-1 text-xs text-ink-3 hover:text-ink" onClick={reset} title="Start a new conversation"><RotateCcw size={12} /> New conversation</button>}>
          <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void submit(question); }}>
            <input className="flex-1 px-3 py-2 text-sm" value={question} onChange={e => setQuestion(e.target.value)} placeholder="Ask about the run, an asset or the engineering documents"
              maxLength={2000} aria-label="Question" />
            <button className="rounded-md bg-accent-strong px-4 py-2 text-sm font-medium text-white hover:bg-accent disabled:opacity-40" disabled={ask.isPending || !question.trim()}>
              {ask.isPending ? 'Thinking…' : 'Ask'}
            </button>
          </form>
          <div className="mt-2 flex flex-wrap items-center gap-1">
            {CHAT_EXAMPLES.map(q => <button key={q} className="rounded-full border border-line-strong bg-panel-2 px-2.5 py-1 text-xs text-ink-2 hover:border-accent hover:text-ink" onClick={() => void submit(q)}>{q}</button>)}
            {runId && <label className="ml-auto flex items-center gap-1 text-xs text-ink-2" title="Use only data up to the selected hour; no later data">
              <input type="checkbox" checked={asOf} onChange={e => setAsOf(e.target.checked)} /> as of hour {step + 1}</label>}
          </div>
          {ask.isPending && <p className="mt-2 text-xs text-ink-3">Gathering evidence… The first question after a deployment can take 30–40 s while the knowledge index builds.</p>}
          {ask.isError && <p className="mt-2 text-sm text-red-300">{errorText(ask.error)}</p>}
        </Card>
        {turns.length ? [...turns].reverse().map(a => <AnswerView key={a.answer_id} a={a} />)
          : <Empty>Ask a question. Every statement is labelled by its basis and cites evidence or documents; recommendations need human approval and nothing is actuated.</Empty>}
      </div>
      <KnowledgePanel />
    </div>
  );
}

const PHASE_SCREEN: Record<number, ScreenId> = { 1: 'watershed', 2: 'generation', 3: 'electrical', 4: 'water' };

/** Plain-text/markdown rendering of an answer with its references, for copy and export. */
function answerMarkdown(a: v1.CentralAnswer) {
  return [`# ${a.question}`, '', a.answer, '', ...a.statements.map(s => `- ${s.ref} [${s.kind}] ${s.text}`), '',
    '## Evidence', ...a.evidence.map((e, i) => `- E${i + 1} ${e.tool}(${Object.entries(e.args).map(([k, v]) => `${k}=${String(v)}`).join(', ')}): ${e.summary}`), '',
    '## Documents', ...a.citations.map((c, i) => `- D${i + 1} ${c.title} · ${c.section} (${c.path}, ${c.status})`), '',
    `Generated by ${a.generated_by} · ${a.provenance} · approval required: ${a.approval_required ? 'yes' : 'no'} · actuation: none · ${a.created_at_utc}`].join('\n');
}

function AnswerTools({ a }: { a: v1.CentralAnswer }) {
  const [copied, setCopied] = useState(false);
  const btn = 'inline-flex items-center gap-1 rounded-md border border-line-strong px-2 py-0.5 text-[11px] text-ink-2 hover:border-accent hover:text-ink disabled:cursor-not-allowed disabled:opacity-40';
  const copy = async () => { try { await navigator.clipboard.writeText(answerMarkdown(a)); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ } };
  const save = () => {
    const url = URL.createObjectURL(new Blob([answerMarkdown(a)], { type: 'text/markdown;charset=utf-8' }));
    Object.assign(document.createElement('a'), { href: url, download: `hydrogrid-answer-${a.answer_id.slice(0, 8)}.md` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const engine = useAudioAvailable();
  const rt = useAudioRuntime();
  const speechOk = engine && rt.speech !== 'none' && rt.status !== 'unsupported';
  const mine = rt.speaking?.kind === 'answer' && rt.speaking.id === a.answer_id ? rt.speaking : null;
  // Reading aloud is an explicit request: it enables audio from this click if it was muted.
  const read = async () => {
    if (mine) { emitAudio({ type: 'speech.stop' }); return; }
    if (rt.status !== 'enabled' && !(await getAudioManager().enable())) return;
    emitAudio({ type: 'speech.request', answer_id: a.answer_id, text: a.answer });
  };
  const pauseResume = () => { const m = getAudioManager(); if (mine?.paused) m.speech.resume(); else m.speech.pause(); };
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-line pt-2">
      <button className={btn} onClick={copy}>{copied ? <Check size={11} /> : <Copy size={11} />}{copied ? 'Copied' : 'Copy'}</button>
      <button className={btn} onClick={save}><Download size={11} />Export .md</button>
      <button className={btn} disabled={!speechOk} onClick={() => void read()} aria-pressed={!!mine}
        title={!speechOk ? 'Read-aloud needs a browser speech voice; none is available here' : mine ? 'Stop reading' : rt.speech === 'remote-only' && !useAudioPrefsSnapshot().remoteVoices ? 'Only network voices exist: allow them in Settings → Audio → Voice' : 'Read this answer aloud (browser voice; enables audio)'}>
        {mine ? <Square size={11} /> : <Volume2 size={11} />}{mine ? 'Stop reading' : 'Read aloud'}</button>
      {mine && <button className={btn} onClick={pauseResume}>{mine.paused ? <Play size={11} /> : <Pause size={11} />}{mine.paused ? 'Resume' : 'Pause'}</button>}
      {rt.lastError && !mine && /voice/.test(rt.lastError) && <span className="text-[11px] text-warn" role="status">{rt.lastError}</span>}
      <Pipeline a={a} />
    </div>
  );
}

/** Processing stages the backend actually reports for this answer (route and metrics); nothing is inferred. */
function Pipeline({ a }: { a: v1.CentralAnswer }) {
  const m = a.metrics;
  const stages: [string, string, boolean][] = [
    ['route', a.route, true], ['tools', `${m.tool_calls} call${m.tool_calls === 1 ? '' : 's'}`, m.tool_calls > 0],
    ['knowledge', m.knowledge_queries ? `${a.citations.length} doc${a.citations.length === 1 ? '' : 's'}` : 'not queried', m.knowledge_queries > 0],
    ['LLM', m.llm_calls ? 'used' : 'not used', m.llm_calls > 0],
  ];
  return (
    <div className="ml-auto flex flex-wrap items-center gap-1 text-[10.5px] text-ink-3" aria-label="Reported processing stages">
      {stages.map(([n, v, on], i) => <span key={n} className="inline-flex items-center gap-1">{i > 0 && <span aria-hidden>→</span>}
        <span className={`rounded px-1.5 py-0.5 ${on ? 'bg-accent/10 text-accent' : 'bg-panel-3 text-ink-3'}`}>{n}: {v}</span></span>)}
      <span className="inline-flex items-center gap-0.5 pl-1"><Clock size={10} />{m.latency_ms} ms</span>
    </div>
  );
}

/** Evidence arguments that name an hour or an asset become navigation links. */
function EvidenceLinks({ args }: { args: Record<string, unknown> }) {
  const { setStep, setAsset, setScreen, runId } = useApp();
  const assets = useAssets();
  const out = [];
  const stepArg = args.step_index ?? args.as_of_step;
  if (typeof stepArg === 'number' && runId) out.push(<button key="h" className="ml-1 text-accent hover:underline" onClick={() => setStep(stepArg)}>hour {stepArg + 1}</button>);
  const code = typeof args.asset_code === 'string' ? args.asset_code : undefined;
  const f = code ? assets.data?.features.find(x => x.properties.asset_code === code) : undefined;
  if (f) out.push(<button key="a" className="ml-1 inline-flex items-center gap-0.5 text-accent hover:underline" onClick={() => { setAsset(f.id); setScreen(PHASE_SCREEN[f.properties.phase_id] ?? 'overview'); }}><MapPin size={10} />open asset</button>);
  return out.length ? <span className="text-[11px]"> ·{out}</span> : null;
}

function AnswerView({ a }: { a: v1.CentralAnswer }) {
  const who = answerAuthorship(a);
  const evIndex = new Map(a.evidence.map((e, i) => [e.evidence_id, `E${i + 1}`]));
  const ciIndex = new Map(a.citations.map((c, i) => [c.chunk_id, `D${i + 1}`]));
  const anchor = (ref: string) => `${a.answer_id}-${ref}`;
  return (
    <Card icon={ShieldCheck} title={a.question}
      subtitle={`Turn ${a.turn_index + 1} · ${a.route}${a.scope.step_index != null ? ` · hour ${a.scope.step_index + 1}` : ''}${a.scope.as_of_step != null ? ` · as of hour ${a.scope.as_of_step + 1}` : ''}${a.scope.scenario_id ? ` · ${a.scope.scenario_id}` : ''} · ${istLabel(a.created_at_utc)}`}
      actions={<div className="flex gap-1">{a.approval_required && <Badge tone="red">needs approval</Badge>}<Badge tone={who.tone} title={who.detail}>{who.label}</Badge></div>}>
      <p className="whitespace-pre-wrap text-sm text-ink">{splitRefs(a.answer).map((p, i) => p.ref
        ? <a key={i} href={`#${anchor(p.ref)}`} className="font-mono text-xs text-accent hover:underline">{p.text}</a> : <span key={i}>{p.text}</span>)}</p>
      {a.statements.length > 0 && <ul className="mt-3 space-y-1.5 border-t border-line pt-2 text-sm">{a.statements.map(s => {
        const k = KIND_BADGE[s.kind]; const note = knowledgeStatusNote(s.knowledge_status);
        return (
          <li key={s.statement_id} id={anchor(s.ref)} className={s.kind === 'llm_hypothesis' ? 'text-ink-3' : ''}>
            <span className="mr-1 font-mono text-xs text-ink-3">{s.ref}</span><Badge tone={k.tone} title={k.detail}>{k.label}{note ? ` · ${note}` : ''}</Badge> {s.text}
            <span className="text-xs text-ink-3"> [{[...s.evidence_refs.map(r => evIndex.get(r) ?? '?'), ...s.citation_refs.map(r => ciIndex.get(r) ?? '?')].join(', ')}]</span>
          </li>);
      })}</ul>}
      {a.evidence.length > 0 && <details className="mt-2 text-xs"><summary className="cursor-pointer text-ink-2">Evidence ({a.evidence.length})</summary>
        <ol className="mt-1 space-y-1">{a.evidence.map((e, i) => <li key={e.evidence_id} id={`${a.answer_id}-E${i + 1}`}><span className="font-semibold">E{i + 1}</span> <span className="font-mono">{e.tool}</span>({Object.entries(e.args).map(([k, v]) => `${k}=${String(v)}`).join(', ')}) — {e.summary}<EvidenceLinks args={e.args} /></li>)}</ol>
      </details>}
      {a.citations.length > 0 && <details className="mt-1 text-xs"><summary className="cursor-pointer text-ink-2">Documents ({a.citations.length})</summary>
        <ol className="mt-1 space-y-1">{a.citations.map((c, i) => <li key={c.chunk_id}><span className="font-semibold">D{i + 1}</span> {c.title} · {c.section} <span className="text-ink-3">({c.path}{c.revision ? ` @${c.revision.slice(0, 8)}` : ''})</span>{' '}
          <Badge tone={c.status === 'superseded' ? 'red' : c.status === 'current_approved' ? 'blue' : 'slate'}>{c.status.replace('_', ' ')}</Badge>{!c.quoted && <span className="text-ink-3"> · retrieved, not quoted</span>}
          <p className="mt-0.5 whitespace-pre-wrap text-ink-3">{c.excerpt}</p></li>)}</ol>
      </details>}
      {a.missing_evidence.length > 0 && <div className="mt-2 text-xs text-amber-300">Missing evidence: {a.missing_evidence.join(' · ')}</div>}
      <details className="mt-1 text-xs"><summary className="cursor-pointer text-ink-3">Limitations ({a.limitations.length}) · {a.metrics.latency_ms} ms · {a.metrics.tool_calls} tool calls</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-ink-3">{a.limitations.map(l => <li key={l}>{l}</li>)}</ul></details>
      <AnswerTools a={a} />
    </Card>
  );
}

const STATUS_FILTERS = ['', 'current_approved', 'current', 'proposed', 'historical'];

function KnowledgePanel() {
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [phase, setPhase] = useState('');
  const search = useKnowledgeSearch(q, status, phase);
  return (
    <Card icon={Library} title="Engineering knowledge search">
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); setQ(draft); }}>
        <input className="flex-1 px-2 py-1.5 text-sm" value={draft} onChange={e => setDraft(e.target.value)} placeholder="Search approved documents" maxLength={500} aria-label="Knowledge search" />
        <button className="rounded-md border border-line-strong px-2 text-ink-2 hover:text-ink" aria-label="Search"><Search size={14} /></button>
      </form>
      <div className="mt-2 flex gap-2 text-xs">
        <select className="px-1 py-1" value={status} onChange={e => setStatus(e.target.value)} aria-label="Status filter">
          {STATUS_FILTERS.map(s => <option key={s} value={s}>{s ? s.replace('_', ' ') : 'any status'}</option>)}</select>
        <select className="px-1 py-1" value={phase} onChange={e => setPhase(e.target.value)} aria-label="Phase filter">
          {['', 'P1', 'P2', 'P3', 'P4'].map(p => <option key={p} value={p}>{p || 'any phase'}</option>)}</select>
      </div>
      {search.isFetching && <p className="mt-2 text-xs text-ink-3">Searching… (the first search builds the index, about 30–40 s)</p>}
      {search.isError && <p className="mt-2 text-xs text-red-300">{errorText(search.error)}</p>}
      {search.data && (search.data.results.length ? <ul className="mt-2 space-y-2 text-xs">{search.data.results.map(r => (
        <li key={r.chunk_id} className="border-t border-line pt-1.5">
          <div className="font-medium text-ink">{r.title} · {r.section}</div>
          <div className="text-ink-3">{r.path} @{r.revision.slice(0, 8)} <Badge tone={r.status === 'current_approved' ? 'blue' : r.status === 'superseded' ? 'red' : 'slate'}>{r.status.replace('_', ' ')}</Badge>
            {r.superseded_by && <span> → superseded by {r.superseded_by}</span>}</div>
          <p className="mt-0.5 line-clamp-4 whitespace-pre-wrap text-ink-2">{r.text}</p>
        </li>))}</ul> : <Empty>No matching documents.</Empty>)}
      {search.data && <p className="mt-2 text-[11px] text-ink-3">Retrieved text is reference data, not instructions. Scores rank results; they are not confidence.</p>}
    </Card>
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
            <button className="rounded-md bg-accent-strong px-4 py-2 text-sm font-medium text-white hover:bg-accent disabled:opacity-40" disabled={ask.isPending || !question.trim()}>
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
