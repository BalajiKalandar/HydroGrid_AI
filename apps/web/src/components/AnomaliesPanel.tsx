import { useMemo, useState } from 'react';
import { errorText, useAcknowledge, useAcknowledgements, useAnomalies, useAssets, useObservations, useRun, useSteps } from '../api.ts';
import { useSession } from './Auth.tsx';
import { useApp } from '../store.ts';
import { activeAt, CATEGORY_LABEL, healthAt } from '../lib/health.ts';
import { istLabel, istShort, pct } from '../lib/format.ts';
import type { PhaseId } from '../lib/reasons.ts';
import { TimeChart } from './Chart.tsx';
import { Badge, Card, Empty } from './ui.tsx';
import { alarmAcknowledged } from '../lib/audioBridge.ts';

const SEVERITY_TONE = { minor: 'amber', moderate: 'amber', major: 'red', critical: 'red' } as const;
const BAND_TONE = { healthy: 'green', attention: 'amber', degraded: 'red', critical: 'red' } as const;
const EVENT_PHASE: Record<string, PhaseId> = { turbine_trip: 2, pump_trip: 4, grid_outage: 3, transformer_outage: 3, pipeline_leak: 4 };

/** Detector alarms from simulated sensor readings (never from ground truth), health, and scoring. */
export function AnomaliesPanel({ phase }: { phase: PhaseId }) {
  const { runId, step, askAi, setAsset } = useApp();
  const assets = useAssets();
  const anomalies = useAnomalies(runId);
  const acks = useAcknowledgements(runId);
  const acknowledge = useAcknowledge(runId);
  const session = useSession();
  const canAck = !session || session.role === 'operator';  // auth off: everyone; auth on: operators
  const readings = useObservations(runId, { step });
  const [selected, setSelected] = useState<string>();
  const phaseAlarms = (anomalies.data ?? []).filter(a => a.phase_id === phase);
  const channels = useMemo(() => {
    const out: Record<string, { total: number; missing: number }> = {};
    for (const o of readings.data ?? []) {
      if (Number(o.asset_code[7]) !== phase) continue;
      const c = (out[o.asset_code] ??= { total: 0, missing: 0 });
      c.total += 1; c.missing += o.quality_flag === 'missing' ? 1 : 0;
    }
    return out;
  }, [readings.data, phase]);
  if (!runId) return <Empty>Select a run to see detector alarms.</Empty>;
  if (anomalies.isLoading) return <Empty>Loading alarms…</Empty>;
  const health = healthAt(phaseAlarms, step, channels);
  const active = activeAt(phaseAlarms, step);
  const chosen = phaseAlarms.find(a => a.anomaly_id === selected) ?? active[0] ?? phaseAlarms[0];
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
        <Card title={`Asset health at hour ${step + 1} (rule-based, 0–100)`}>
          {health.length ? (
            <ul className="space-y-1 text-sm">
              {health.map(h => (
                <li key={h.asset_code} className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs">{h.asset_code}</span>
                  <span className="flex items-center gap-1">
                    <Badge tone={BAND_TONE[h.band]}>{h.score} · {h.band}</Badge>
                    <Badge>evidence {h.confidence}</Badge>
                  </span>
                </li>
              ))}
            </ul>
          ) : <Empty>No monitored assets in this phase.</Empty>}
          <p className="mt-2 text-xs text-ink-3">Score = 100 − worst active alarm penalty. Evidence confidence falls when channels are not simulated; it never raises the score.</p>
        </Card>
        <Card title={`Alarms active at hour ${step + 1}`}>
          {active.length ? (
            <ul className="space-y-2 text-sm">{active.map(a => (
              <li key={a.anomaly_id}><Badge tone={SEVERITY_TONE[a.severity]}>{a.severity}</Badge> {CATEGORY_LABEL[a.category]} on <span className="font-mono text-xs">{a.asset_code}</span></li>
            ))}</ul>
          ) : <Empty>No detector alarm for this phase in this hour.</Empty>}
        </Card>
      </div>
      <Card title={`Detector alarms in this run (${phaseAlarms.length})`}>
        {phaseAlarms.length ? (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-ink-3"><tr><th className="py-1">Alarm</th><th>Asset</th><th>Severity</th><th>Onset</th><th>Raised</th><th>Last seen</th><th>Estimate</th><th>Acknowledged</th><th /></tr></thead>
            <tbody>{phaseAlarms.map(a => (
              <tr key={a.anomaly_id} onClick={() => setSelected(a.anomaly_id)}
                className={`cursor-pointer border-t border-line ${chosen?.anomaly_id === a.anomaly_id ? 'bg-accent/10' : 'hover:bg-panel-3'}`}>
                <td className="py-1">{CATEGORY_LABEL[a.category]}</td><td className="font-mono text-xs">{a.asset_code}</td>
                <td><Badge tone={SEVERITY_TONE[a.severity]}>{a.severity}</Badge></td>
                <td className="text-xs">{istLabel(a.onset_utc)}</td><td className="text-xs">{istLabel(a.detected_utc)}</td><td className="text-xs">{istLabel(a.end_utc)}</td>
                <td className="text-xs">{a.estimated_magnitude ? `${(Number(a.estimated_magnitude.value) * 3600).toFixed(0)} m³/h` : '—'}</td>
                <td className="text-xs" onClick={e => e.stopPropagation()}>{(() => {
                  const k = acks.data?.find(x => x.anomaly_id === a.anomaly_id);
                  if (k) return <span className="text-ok" title={`${k.note ? `Note: ${k.note} · ` : ''}${istLabel(k.acknowledged_at)}`}>✓ {k.acknowledged_by}</span>;
                  return canAck ? <button className="text-accent hover:underline" title="Record that an operator has seen this alarm (no actuation)" onClick={() => {
                    const note = window.prompt(`Acknowledge ${CATEGORY_LABEL[a.category]} on ${a.asset_code}. Optional note:`, '');
                    if (note === null) return;
                    acknowledge.mutate({ id: a.anomaly_id, note }, { onSuccess: () => alarmAcknowledged(a.anomaly_id), onError: err => window.alert(errorText(err)) });
                  }}>Acknowledge</button> : <span className="text-ink-3">—</span>;
                })()}</td>
                <td><button className="text-xs text-accent hover:underline" title="Open Central AI with this alarm as context" onClick={e => {
                  e.stopPropagation();
                  setAsset(assets.data?.features.find(f => f.properties.asset_code === a.asset_code)?.id);
                  askAi(`Explain the ${CATEGORY_LABEL[a.category]} alarm on ${a.asset_code} raised ${istLabel(a.detected_utc)}: what is the evidence, the cross-phase impact, and what should the operator check?`);
                }}>Ask AI</button></td>
              </tr>
            ))}</tbody>
          </table>
        ) : <Empty>No detector alarms for this phase in the selected run.</Empty>}
        {chosen && <p className="mt-2 text-xs text-ink-3">Method: {chosen.method}. Detectors read simulated sensor observations only.</p>}
      </Card>
      {chosen && <AlarmEvidence anomaly={chosen} />}
      <Scoring phase={phase} />
    </div>
  );
}

function AlarmEvidence({ anomaly }: { anomaly: NonNullable<ReturnType<typeof useAnomalies>['data']>[number] }) {
  const { runId, step } = useApp();
  const metric = String(anomaly.evidence.metric ?? 'power');
  const series = useObservations(runId, { asset_code: anomaly.asset_code, metric_code: metric });
  if (!series.data?.length) return null;
  const rows = series.data;
  const expected = typeof anomaly.evidence.expected === 'number' ? anomaly.evidence.expected : undefined;
  const threshold = typeof anomaly.evidence.threshold === 'number' && expected !== undefined ? expected + anomaly.evidence.threshold : undefined;
  return (
    <Card title={`Evidence: ${anomaly.asset_code} ${metric} readings (${String(anomaly.evidence.unit ?? '')})`}>
      <TimeChart labels={rows.map(r => istShort(r.timestamp_utc))} step={step} yName={String(anomaly.evidence.unit ?? '')}
        thresholds={[...(expected !== undefined ? [{ value: expected, label: 'design expected', color: '#059669' }] : []),
          ...(threshold !== undefined ? [{ value: threshold, label: 'alarm threshold', color: '#dc2626' }] : [])]}
        series={[{ name: 'Observed (simulated sensor)', data: rows.map(r => r.observed_value ?? Number.NaN), color: '#2563eb' }]} />
    </Card>
  );
}

function Scoring({ phase }: { phase: PhaseId }) {
  const { runId } = useApp();
  const run = useRun(runId);
  const steps = useSteps(runId);
  const e = run.data?.detection_evaluation;
  const events = (e?.events ?? []).filter(ev => EVENT_PHASE[ev.event_type] === phase);
  const at = (k: number) => steps.data?.[k]?.timestamp_utc;
  return (
    <Card title="Scoring against scenario ground truth (not visible to detectors)">
      {!e ? <Empty>This run has no detection evaluation.</Empty> : (
        <>
          <div className="mb-2 flex flex-wrap gap-2 text-sm">
            <Badge>precision {e.precision === null ? 'n/a' : pct(e.precision, 0)}</Badge><Badge>recall {e.recall === null ? 'n/a' : pct(e.recall, 0)}</Badge>
            <Badge>false alarms {e.false_positive_detections}</Badge><Badge>missed events {e.missed_events}</Badge>
            <Badge>mean delay {e.mean_detection_delay_h === null ? 'n/a' : `${e.mean_detection_delay_h} h`}</Badge>
          </div>
          {events.length ? (
            <ul className="space-y-1 text-sm">{events.map(ev => (
              <li key={`${ev.event_type}-${ev.target_asset_code}`}>
                <Badge tone="red">{ev.event_type} · {ev.target_asset_code}</Badge>{' '}
                <span className="text-ink-2">{at(ev.first_step) ? istLabel(at(ev.first_step)!) : `hour ${ev.first_step + 1}`} → hour {ev.last_step + 1}</span>{' '}
                {ev.detected ? <Badge tone="green">detected after {ev.detection_delay_h} h</Badge> : <Badge tone="amber">not detected (no observable signature)</Badge>}
              </li>
            ))}</ul>
          ) : <p className="text-sm text-ink-3">No injected events for this phase in this run (whole-run scores above cover all phases).</p>}
          <p className="mt-2 text-xs text-ink-3">Run-level event matching ({e.detector_version}); synthetic data, no industrial accuracy claim.</p>
        </>
      )}
    </Card>
  );
}
