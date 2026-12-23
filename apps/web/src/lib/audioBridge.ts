/**
 * Audio lifecycle bridge (U7, rewritten for A0–A2). Registers the single audio engine and translates authoritative
 * app state into typed AudioEvents:
 *  - project/version/run switches emit `scope.change` (the engine drops loops, repeats, queued speech);
 *  - every step change carries its origin and playback session; alarm decisions are made by AlarmTracker
 *    (lib/audio/alarmPolicy.ts): only forward playback sounds detector alarms, once per anomaly id per session;
 *  - anomaly data is accepted only when it belongs to the selected run (stale query data is ignored);
 *  - acknowledgements come from the API (initial list) and from confirmed acknowledge calls;
 *  - continuous acoustic snapshots come from the selected run's step records;
 *  - job transitions are observed only while audio is enabled (no extra polling for a muted user).
 * Visual alarms never depend on this bridge.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useAcknowledgements, useAnomalies, useAssets, useJobs, useSteps } from '../api.ts';
import { useApp } from '../store.ts';
import { AlarmTracker } from './audio/alarmPolicy.ts';
import { disposeAudioManager, getAudioManager } from './audio/manager.ts';
import { useAudioRuntime } from './audio/runtime.ts';
import { acousticSnapshot, runNorms } from './audio/snapshot.ts';
import { emitAudio, registerAudioSink, type AlarmRef, type JobOutcome } from './audioEvents.ts';
import { onSession, getSession } from './session.ts';
import type { Design } from './twins.ts';

const tracker = new AlarmTracker();

/** Call after the acknowledgement API call succeeded (never on click or on failure). */
export function alarmAcknowledged(anomalyId: string) {
  tracker.acknowledge(anomalyId);
  emitAudio({ type: 'alarm.acknowledged', anomaly_id: anomalyId });
}

if (import.meta.hot) import.meta.hot.dispose(() => disposeAudioManager());

export function useAudioBridge() {
  useEffect(() => registerAudioSink(getAudioManager()), []);
  // Logout or session expiry: stop every sound and utterance.
  useEffect(() => {
    let had = !!getSession();
    return onSession(() => { const now = !!getSession(); if (had && !now) emitAudio({ type: 'session.end' }); had = now; });
  }, []);

  const { projectId, versionId, runId, step, playing, screen, stepOrigin, playSession } = useApp();
  const enabled = useAudioRuntime(s => s.status === 'enabled');
  const anomalies = useAnomalies(runId);
  const acks = useAcknowledgements(runId);
  const steps = useSteps(runId);
  const assets = useAssets();
  const prev = useRef<{ step: number; key: string; session: number }>({ step, key: '', session: playSession });
  const scopeKey = `${projectId}|${versionId ?? ''}|${runId ?? ''}`;

  useEffect(() => { emitAudio({ type: 'scope.change', project_id: projectId, version_id: versionId ?? null, run_id: runId ?? null }); }, [projectId, versionId, runId]);
  useEffect(() => { emitAudio({ type: 'ui.navigate', screen }); }, [screen]);
  useEffect(() => { emitAudio({ type: 'timeline.play', playing }); }, [playing]);
  useEffect(() => { for (const a of acks.data ?? []) tracker.acknowledge(a.anomaly_id); }, [acks.data]);

  const alarms = useMemo<AlarmRef[]>(() => (anomalies.data ?? []).filter(a => a.simulation_run_id === runId).map(a => ({
    anomaly_id: a.anomaly_id, run_id: a.simulation_run_id, severity: a.severity, asset_code: a.asset_code, category: a.category,
    phase_id: a.phase_id, detected_step: a.detected_step, end_step: a.end_step,
  })), [anomalies.data, runId]);

  useEffect(() => {
    const before = prev.current;
    const sameScope = before.key === scopeKey && before.session === playSession;
    prev.current = { step, key: scopeKey, session: playSession };
    emitAudio({ type: 'timeline.step', step, playing, origin: stepOrigin, session: playSession });
    const actions = tracker.advance({ scopeKey, session: playSession, from: sameScope ? before.step : step, to: step, origin: stepOrigin, playing, alarms });
    for (const a of actions) {
      const alarm = { ...a.alarm, acknowledged: tracker.acked.has(a.alarm.anomaly_id) };
      if (a.kind === 'raise') emitAudio({ type: 'alarm.raised', severity: alarm.severity, asset_code: alarm.asset_code, category: alarm.category, anomaly_id: alarm.anomaly_id, alarm, coalesced: a.coalesced });
      else if (a.kind === 'escalate') emitAudio({ type: 'alarm.escalated', alarm, from: a.from });
      else emitAudio({ type: 'alarm.recovered', alarm });
    }
  }, [step, scopeKey, playSession]); // eslint-disable-line react-hooks/exhaustive-deps

  // Continuous acoustic state of the selected hour (A3/A4).
  const design = useMemo<Design>(() => Object.fromEntries((assets.data?.features ?? []).map(f => [f.properties.asset_code, f.properties.design_parameters])), [assets.data]);
  const norms = useMemo(() => (steps.data ? runNorms(steps.data) : null), [steps.data]);
  const current = steps.data?.[Math.min(step, (steps.data?.length ?? 1) - 1)];
  const snapshot = useMemo(() => (runId && current && norms && steps.data ? acousticSnapshot(runId, current, norms, design) : null), [runId, current, norms, design, steps.data]);
  useEffect(() => { emitAudio({ type: 'state.snapshot', snapshot, playing }); }, [snapshot, playing]);

  // Confirmed job transitions (only polled while audio is enabled).
  const jobs = useJobs(enabled ? projectId : undefined);
  const seen = useRef(new Map<string, JobOutcome>());
  useEffect(() => { seen.current.clear(); }, [projectId]);
  useEffect(() => {
    for (const j of jobs.data ?? []) {
      if (j.project_id !== projectId) continue;
      const was = seen.current.get(j.job_id);
      seen.current.set(j.job_id, j.status);
      if (was && was !== j.status) emitAudio({ type: 'job.status', job_id: j.job_id, kind: j.kind, status: j.status });
    }
  }, [jobs.data, projectId]);
}
