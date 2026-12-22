import type { RunDetail, RunRequest } from './types.ts';

export type VerificationFlag = 'ac_load_flow' | 'hydraulic_network';

/** The same request as `run` (scenario, mode, start, duration, manual fraction, existing verification flags) plus `flag`. */
export function rerunRequest(run: RunDetail, flag: VerificationFlag): RunRequest {
  const r = { ...run, ...run.request };
  return {
    schema_version: '1.0.0', scenario_id: r.scenario_id as RunRequest['scenario_id'], dispatch_mode: r.dispatch_mode!,
    duration_hours: r.duration_hours!, start_utc: r.start_utc!,
    ...(r.dispatch_mode === 'manual' && r.manual_pump_fraction != null ? { manual_pump_fraction: r.manual_pump_fraction } : {}),
    ...(run.request?.ac_load_flow ? { ac_load_flow: true } : {}),
    ...(run.request?.hydraulic_network ? { hydraulic_network: true } : {}),
    ...(Array.isArray(run.request?.extra_events) && run.request.extra_events.length ? { extra_events: run.request.extra_events as RunRequest['extra_events'] } : {}),
    [flag]: true,
  };
}
