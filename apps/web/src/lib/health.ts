import type { v1 } from '@hydrogrid/contracts';

export type Anomaly = v1.Anomaly;
/** Spec 05 health bands. Scores are rule-based indicators, not certified failure probabilities. */
export const BANDS = [[80, 'healthy'], [60, 'attention'], [40, 'degraded'], [0, 'critical']] as const;
const PENALTY: Record<Anomaly['severity'], number> = { minor: 15, moderate: 30, major: 50, critical: 70 };

export const activeAt = (anomalies: Anomaly[], step: number) => anomalies.filter(a => a.start_step <= step && step <= a.end_step);
export const band = (score: number) => BANDS.find(([min]) => score >= min)![1];

/**
 * Health per asset at one hour: 100 minus the worst active alarm penalty. Confidence drops when the
 * asset's channels are mostly unsimulated (missing evidence lowers confidence, never the score).
 */
export function healthAt(anomalies: Anomaly[], step: number, channels: Record<string, { total: number; missing: number }> = {}) {
  const worst = new Map<string, Anomaly>();
  for (const a of activeAt(anomalies, step)) {
    const current = worst.get(a.asset_code);
    if (!current || PENALTY[a.severity] > PENALTY[current.severity]) worst.set(a.asset_code, a);
  }
  const codes = new Set([...Object.keys(channels), ...worst.keys()]);
  return [...codes].sort().map(code => {
    const a = worst.get(code);
    const score = 100 - (a ? PENALTY[a.severity] : 0);
    const c = channels[code];
    const coverage = c && c.total ? 1 - c.missing / c.total : 1;
    return { asset_code: code, score, band: band(score), cause: a?.category ?? null,
      confidence: coverage >= 0.66 ? 'high' : coverage >= 0.33 ? 'medium' : 'low' as 'high' | 'medium' | 'low' };
  });
}

export const CATEGORY_LABEL: Record<Anomaly['category'], string> = {
  leak: 'Leak (district inflow above design demand)', unit_unavailable_suspected: 'Unit unavailable (suspected)',
  transformer_overload: 'Transformer at continuous limit', transformer_loading_warning: 'Transformer loading warning',
  supply_interruption: 'Supply interruption',
};
