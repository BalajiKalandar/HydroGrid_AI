/**
 * Alarm sonification policy (A2), pure and testable. Decides which detector alarms may sound when the step changes:
 *  - only forward `playback` (the timeline timer) sounds alarms; seek, keyboard step, chart/heatmap click, run switch,
 *    presentation jump and loop wrap recompute state silently (no historical replay);
 *  - each anomaly_id sounds at most once per playback session; an explicit replay starts a new session;
 *  - a skipped interval (timer lag, high speed) is coalesced: bounded actions, highest severity first;
 *  - escalation: same asset and category, higher severity than already announced this session;
 *  - recovery: forward playback crosses the hour after the detector's own end_step for an announced, unacknowledged
 *    alarm with no other announced alarm still active on that asset (evidence, not seek or end of run);
 *  - acknowledged alarms never repeat; acknowledgement does not silence other alarms.
 * Detection only: an alarm is eligible from its detected_step (never its onset), and never from injected events.
 */
import { SEVERITY_RANK, type AlarmRef, type Severity } from '../audioEvents.ts';
import type { StepOrigin } from '../../store.ts';

export type AlarmAction =
  | { kind: 'raise'; alarm: AlarmRef; coalesced: number }
  | { kind: 'escalate'; alarm: AlarmRef; from: Severity }
  | { kind: 'recover'; alarm: AlarmRef };

export interface AdvanceInput {
  scopeKey: string; session: number; from: number; to: number; origin: StepOrigin; playing: boolean; alarms: AlarmRef[];
}

/** Longest interval coalesced at once; anything longer is treated as a jump (silent). */
export const MAX_COALESCE_STEPS = 12;
/** At most this many alarm actions per advance (the rest are counted in `coalesced`). */
export const MAX_ACTIONS = 3;

export class AlarmTracker {
  private scopeKey = '';
  private session = Number.NaN;
  private announced = new Map<string, AlarmRef>();
  private recovered = new Set<string>();
  readonly acked = new Set<string>();

  /** New project/version/run scope: forget announcements (acknowledgements are keyed by globally unique anomaly ids). */
  private resetScope(scopeKey: string, session: number) {
    this.scopeKey = scopeKey; this.session = session;
    this.announced.clear(); this.recovered.clear();
  }

  acknowledge(id: string) { this.acked.add(id); }
  isAnnounced(id: string) { return this.announced.has(id); }

  advance(i: AdvanceInput): AlarmAction[] {
    if (i.scopeKey !== this.scopeKey) this.resetScope(i.scopeKey, i.session);
    else if (i.session !== this.session) { this.session = i.session; this.announced.clear(); this.recovered.clear(); }
    if (i.origin !== 'playback' || !i.playing || i.to <= i.from || i.to - i.from > MAX_COALESCE_STEPS) return [];
    // Playback starting at hour 0 also covers detections at hour 0 (there is no earlier step to cross from).
    const inWindow = (s: number) => (s > i.from || (i.from === 0 && s === 0)) && s <= i.to;
    const actions: AlarmAction[] = [];

    const fresh = i.alarms
      .filter(a => inWindow(a.detected_step) && !this.announced.has(a.anomaly_id))
      .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.detected_step - b.detected_step);
    const raised: AlarmAction[] = [];
    for (const a of fresh) {
      const prior = [...this.announced.values()].filter(b => b.asset_code === a.asset_code && b.category === a.category)
        .sort((x, y) => SEVERITY_RANK[y.severity] - SEVERITY_RANK[x.severity])[0];
      this.announced.set(a.anomaly_id, a);
      if (prior && SEVERITY_RANK[a.severity] > SEVERITY_RANK[prior.severity]) raised.push({ kind: 'escalate', alarm: a, from: prior.severity });
      else if (!prior || SEVERITY_RANK[a.severity] >= SEVERITY_RANK[prior.severity]) raised.push({ kind: 'raise', alarm: a, coalesced: 0 });
      // A lower-severity repeat on an already announced asset/category stays visual only.
    }
    // Recovery evidence (the detector's episode ended inside the traversed interval), checked after new alarms are
    // registered so an asset that is still (or again) in alarm never gets a recovery chime.
    for (const a of this.announced.values()) {
      if (this.recovered.has(a.anomaly_id) || this.acked.has(a.anomaly_id) || !inWindow(a.end_step + 1)) continue;
      const stillActive = [...this.announced.values()].some(b => b.anomaly_id !== a.anomaly_id && b.asset_code === a.asset_code && b.detected_step <= i.to && b.end_step >= i.to);
      this.recovered.add(a.anomaly_id);
      if (!stillActive) actions.push({ kind: 'recover', alarm: a });
    }

    const kept = raised.slice(0, MAX_ACTIONS);
    const dropped = raised.length - kept.length;
    if (dropped > 0) { const first = kept.find(k => k.kind === 'raise'); if (first && first.kind === 'raise') first.coalesced = dropped; }
    return [...kept, ...actions].slice(0, MAX_ACTIONS + 2);
  }

  /** Announced, unacknowledged critical alarms still active at `step` (eligible for the bounded repeat). */
  activeCritical(step: number): AlarmRef[] {
    return [...this.announced.values()].filter(a => a.severity === 'critical' && !this.acked.has(a.anomaly_id) && !this.recovered.has(a.anomaly_id)
      && a.detected_step <= step && a.end_step >= step);
  }
}
