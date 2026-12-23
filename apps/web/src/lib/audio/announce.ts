/**
 * Deterministic voice announcement templates (A5), pure. Grounded only in the event's own fields: severity, detector
 * category, asset code and detection hour. No numbers are invented and nothing claims an action was taken.
 * Project names and file names are never spoken unsolicited.
 */
import type { AlarmRef, JobOutcome, Severity } from '../audioEvents.ts';

const CATEGORY: Record<string, string> = {
  leak: 'suspected leak', unit_unavailable_suspected: 'unit unavailable, suspected', transformer_overload: 'transformer overload',
  transformer_loading_warning: 'transformer loading warning', supply_interruption: 'supply interruption',
};
const SEV: Record<Severity, string> = { minor: 'Minor', moderate: 'Moderate', major: 'Major', critical: 'Critical' };

export function assetWords(code: string) {
  const m = /^HG\d{3}-P(\d)-([A-Z]{3})(\d{3})$/.exec(code);
  return m ? `phase ${m[1]}, ${m[2].split('').join(' ')} ${Number(m[3])}` : code;
}
const hour = (step: number) => `simulated hour ${step + 1}`;

export function alarmAnnouncement(a: AlarmRef, kind: 'raise' | 'escalate' | 'recover', from?: Severity): string {
  const what = CATEGORY[a.category] ?? a.category.replace(/_/g, ' ');
  if (kind === 'recover') return `Recovered: ${what} at ${assetWords(a.asset_code)}. The detector episode ended. Alarm remains in the log.`;
  if (kind === 'escalate') return `Escalated from ${from ?? 'lower'} to ${a.severity}: ${what} at ${assetWords(a.asset_code)}, ${hour(a.detected_step)}.`;
  return `${SEV[a.severity]} alarm: ${what} at ${assetWords(a.asset_code)}, detected at ${hour(a.detected_step)}. Review required.`;
}

export function jobAnnouncement(kind: string, status: JobOutcome): string | null {
  const what = kind === 'comparison' ? 'Mode comparison' : 'Simulation run';
  if (status === 'completed') return `${what} completed.`;
  if (status === 'failed') return `${what} failed. See the job log.`;
  if (status === 'cancelled') return `${what} cancelled.`;
  return null;
}

const ACTIONS: Record<string, string> = { upload: 'Upload', validate: 'Validation', freeze: 'Version freeze', approve: 'Assumption approval', create: 'Project creation', kit: 'Example data' };
export function projectAnnouncement(action: string, outcome: 'success' | 'failure' | 'rejected'): string {
  const what = ACTIONS[action] ?? 'Project action';
  return outcome === 'success' ? `${what} finished.` : outcome === 'rejected' ? `${what} rejected.` : `${what} failed.`;
}
