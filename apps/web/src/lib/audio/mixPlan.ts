/**
 * Continuous mix plan (A3/A4), pure. From the acoustic snapshot, the current screen and playback state, decide which
 * ambience and equipment loops should sound and how loud (0–1, before category and master gain). Rules:
 *  - loops play only while the timeline is playing and the page is visible (pause fades them out);
 *  - no rain loop in dry hours, no spillway loop without actual spill, no inverter at zero AC output (night is not a
 *    failure), no transformer hum when de-energised;
 *  - DR-001: distribution pumps sound only with served pumping power; return pumps only with actual return flow;
 *  - DR-002: delivery water and tank release sound independently of pumps (tank-fed supply with pumps stopped);
 *  - bounded: at most MAX_LOOPS loops, strongest first; each screen weights its own phase.
 */
import type { AcousticSnapshot } from './snapshot.ts';

export type LoopKind = 'rain' | 'river' | 'spill' | 'reservoir' | 'turbine' | 'penstock' | 'inverter' | 'transformer' | 'pump' | 'delivery' | 'tank' | 'waves';
export interface PlannedLoop { id: string; kind: LoopKind; category: 'environment' | 'equipment'; level: number; asset?: string; phase: 1 | 2 | 3 | 4 }

export const MAX_LOOPS = 8;
const MIN_LEVEL = 0.03;

/** Per-screen phase weights (1 = this screen's phase, quieter for the others; 0 = silent). */
const SCREEN_WEIGHT: Record<string, [number, number, number, number]> = {
  overview: [0.7, 0.6, 0.45, 0.5],
  watershed: [1, 0.3, 0, 0.15],
  generation: [0.45, 1, 0.25, 0],
  electrical: [0.2, 0.3, 1, 0.15],
  water: [0.35, 0, 0.2, 1],
  explorer: [0.6, 0.6, 0.6, 0.6],
};
const QUIET: [number, number, number, number] = [0.25, 0, 0, 0];

export function screenWeights(screen: string) { return SCREEN_WEIGHT[screen] ?? QUIET; }

export function planLoops(s: AcousticSnapshot | null, opts: { screen: string; playing: boolean; visible: boolean }): PlannedLoop[] {
  if (!s || !opts.playing || !opts.visible) return [];
  const w = screenWeights(opts.screen);
  const out: PlannedLoop[] = [];
  const add = (l: PlannedLoop) => { const level = Math.min(1, l.level * w[l.phase - 1]); if (level >= MIN_LEVEL) out.push({ ...l, level }); };

  if (s.rain && s.rain.band !== 'none') add({ id: 'rain', kind: 'rain', category: 'environment', level: s.rain.level, phase: 1 });
  if (s.river !== null && s.river > 0) add({ id: 'river', kind: 'river', category: 'environment', level: 0.2 + 0.6 * s.river, asset: 'HG001-P1-CAT001', phase: 1 });
  if (s.spill > 0) add({ id: 'spill', kind: 'spill', category: 'environment', level: 0.35 + 0.65 * s.spill, asset: 'HG001-P1-SPW001', phase: 1 });
  if (s.reservoir !== null) add({ id: 'reservoir', kind: 'reservoir', category: 'environment', level: 0.12 + 0.2 * s.reservoir, asset: 'HG001-P1-RES001', phase: 1 });

  for (const t of s.turbines) if (t.running) add({ id: `turbine:${t.code}`, kind: 'turbine', category: 'equipment', level: 0.3 + 0.7 * t.load, asset: t.code, phase: 2 });
  if (s.penstock > 0) add({ id: 'penstock', kind: 'penstock', category: 'environment', level: 0.2 + 0.5 * s.penstock, asset: 'HG001-P1-PST001', phase: 2 });
  if (s.inverter > 0) add({ id: 'inverter', kind: 'inverter', category: 'equipment', level: 0.25 + 0.6 * s.inverter, asset: 'HG001-P2-SPP001', phase: 2 });

  for (const t of s.transformers) if (t.energised) add({ id: `transformer:${t.code}`, kind: 'transformer', category: 'equipment', level: 0.3 + 0.55 * Math.min(1, t.loading), asset: t.code, phase: 3 });

  for (const p of s.returnPumps) if (p.running) add({ id: `pump:${p.code}`, kind: 'pump', category: 'equipment', level: 0.3 + 0.7 * p.load, asset: p.code, phase: 4 });
  if (s.distributionPumping > 0) add({ id: 'pump:distribution', kind: 'pump', category: 'equipment', level: 0.2 + 0.5 * s.distributionPumping, asset: 'HG001-P4-WTP001', phase: 4 });
  if (s.delivery > 0) add({ id: 'delivery', kind: 'delivery', category: 'environment', level: 0.15 + 0.45 * s.delivery, phase: 4 });
  if (s.tankRelease > 0) add({ id: 'tank', kind: 'tank', category: 'environment', level: 0.2 + 0.5 * s.tankRelease, phase: 4 });

  return out.sort((a, b) => b.level - a.level).slice(0, MAX_LOOPS);
}
