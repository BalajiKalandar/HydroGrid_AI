/**
 * U7 audio lifecycle hooks. Translates app state into typed AudioEvents for a future audio engine (A0–A7).
 * Rules a future engine relies on:
 *  - project/version/run switches emit `scope.change` (stop stale loops);
 *  - alarms are emitted only when playback advances one hour forward onto an alarm's detection hour, so scrubbing
 *    or jumping never replays historical alarms; each alarm id is emitted at most once per run;
 *  - visual alarms never depend on this bridge.
 * With no sink registered, emitAudio does nothing.
 */
import { useEffect, useRef } from 'react';
import { useAnomalies } from '../api.ts';
import { useApp } from '../store.ts';
import { emitAudio } from './audioEvents.ts';

export function useAudioBridge() {
  const { projectId, versionId, runId, step, playing, screen } = useApp();
  const anomalies = useAnomalies(runId);
  const prev = useRef<{ step: number; runId?: string }>({ step, runId });
  const announced = useRef(new Set<string>());
  useEffect(() => { announced.current.clear(); emitAudio({ type: 'scope.change', project_id: projectId, version_id: versionId ?? null, run_id: runId ?? null }); }, [projectId, versionId, runId]);
  useEffect(() => { emitAudio({ type: 'ui.navigate', screen }); }, [screen]);
  useEffect(() => { emitAudio({ type: 'timeline.play', playing }); }, [playing]);
  useEffect(() => {
    const before = prev.current;
    prev.current = { step, runId };
    emitAudio({ type: 'timeline.step', step, playing });
    // Only a forward single-hour advance during playback may raise alarm audio.
    if (!playing || before.runId !== runId || step !== before.step + 1) return;
    for (const a of anomalies.data ?? []) {
      if (a.detected_step !== step || announced.current.has(a.anomaly_id)) continue;
      announced.current.add(a.anomaly_id);
      emitAudio({ type: 'alarm.raised', severity: a.severity, asset_code: a.asset_code, category: a.category });
    }
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
}
