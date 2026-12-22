import { MODE_LABEL } from './format.ts';
import type { RunListItem } from './types.ts';

type RunLike = Pick<RunListItem, 'scenario_id' | 'scenario_name' | 'dispatch_mode' | 'manual_pump_fraction' | 'start_utc' | 'duration_hours'
  | 'ac_load_flow' | 'hydraulic_network' | 'custom_events'>;

/** Whether two runs share the forcing window (same start and length), and the inputs that differ between them. */
export function runDiff(a: RunLike, b: RunLike): { sameWindow: boolean; differences: string[] } {
  const d: string[] = [];
  if (a.scenario_id !== b.scenario_id) d.push(`scenario ${a.scenario_id} → ${b.scenario_id}`);
  if (a.dispatch_mode !== b.dispatch_mode) d.push(`mode ${MODE_LABEL[a.dispatch_mode]} → ${MODE_LABEL[b.dispatch_mode]}`);
  else if ((a.manual_pump_fraction ?? null) !== (b.manual_pump_fraction ?? null)) {
    const f = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);
    d.push(`manual pump fraction ${f(a.manual_pump_fraction)} → ${f(b.manual_pump_fraction)}`);
  }
  if ((a.custom_events ?? 0) !== (b.custom_events ?? 0) || (a.custom_events && a.scenario_name !== b.scenario_name))
    d.push(`what-if events ${a.custom_events ?? 0} → ${b.custom_events ?? 0}`);
  if (a.start_utc !== b.start_utc) d.push('start time');
  if (a.duration_hours !== b.duration_hours) d.push(`duration ${a.duration_hours} h → ${b.duration_hours} h`);
  return { sameWindow: a.start_utc === b.start_utc && a.duration_hours === b.duration_hours, differences: d };
}
