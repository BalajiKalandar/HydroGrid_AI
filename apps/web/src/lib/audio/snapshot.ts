/**
 * Acoustic state mapping (A3/A4), pure. Converts the selected run's step record into bounded 0–1 levels for the
 * ambience and equipment loops. Every level comes from an engine field; missing fields give `null` (silent), never
 * an invented value. Normalisation uses registry ratings where they exist, otherwise the run's own maximum.
 *
 * Presentation mappings (documented, not engineering thresholds):
 *  - rain band from hourly rainfall: none 0, light < 2.5 mm/h, moderate < 7.6 mm/h, heavy ≥ 7.6 mm/h (common
 *    meteorological intensity classes, used only to pick the sound texture);
 *  - wind: no wind field exists in the run record, so wind is always null (silent) and documented as unsupported.
 */
import type { Step } from '../types.ts';
import { hydroState, pumpingState, solarState, substationState, type Design } from '../twins.ts';

export type RainBand = 'none' | 'light' | 'moderate' | 'heavy';
export interface UnitSound { code: string; load: number; running: boolean }

export interface AcousticSnapshot {
  run_id: string; step: number;
  rain: { mm: number; band: RainBand; level: number } | null;
  wind: null;
  /** River / natural inflow relative to the run maximum. */
  river: number | null;
  /** Spill discharge relative to the run maximum (0 when nothing spills). */
  spill: number;
  /** Reservoir lapping level (upper fill fraction). */
  reservoir: number | null;
  turbines: UnitSound[];
  penstock: number;
  /** Floating PV inverter loading (AC output / plant AC capacity). */
  inverter: number;
  transformers: { code: string; loading: number; energised: boolean }[];
  returnPumps: UnitSound[];
  /** DR-001 served distribution + irrigation pumping power relative to the run maximum (0 when unpowered). */
  distributionPumping: number;
  /** Delivered water relative to the run maximum; may continue from DR-002 service tanks with pumps stopped. */
  delivery: number;
  /** DR-002 service-tank gravity release this hour (relative to run maximum; 0 before DR-002). */
  tankRelease: number;
}

export interface RunNorms { inflow: number; spill: number; pumping: number; delivered: number; release: number }

const sumDelivered = (s: Step) => Object.values(s.supply ?? {}).reduce((a, e) => a + (e?.delivered_m3 ?? 0), 0);
const release = (s: Step) => Object.values((s as unknown as { service_storage?: Record<string, { release_m3?: number }> }).service_storage ?? {})
  .reduce((a, t) => a + (t?.release_m3 ?? 0), 0);
const pumping = (s: Step) => s.distribution_pumping_w ?? 0;

/** Run-level maxima used to normalise levels (computed once per run). */
export function runNorms(steps: Step[]): RunNorms {
  const max = (f: (s: Step) => number) => steps.reduce((m, s) => Math.max(m, f(s) || 0), 0);
  return { inflow: max(s => s.natural_inflow_m3), spill: max(s => s.upper_spill_m3 + s.lower_spill_m3), pumping: max(pumping), delivered: max(sumDelivered), release: max(release) };
}

const rel = (v: number | undefined | null, of: number) => (typeof v === 'number' && Number.isFinite(v) && of > 0 ? Math.max(0, Math.min(1, v / of)) : 0);

export function rainBand(mm: number): RainBand {
  if (!(mm > 0)) return 'none';
  return mm < 2.5 ? 'light' : mm < 7.6 ? 'moderate' : 'heavy';
}

export function acousticSnapshot(runId: string, step: Step, norms: RunNorms, design: Design = {}): AcousticSnapshot {
  const h = hydroState(step, design), sol = solarState(step, design), sub = substationState(step, design), p = pumpingState(step, design);
  const mm = typeof step.rainfall_mm === 'number' && Number.isFinite(step.rainfall_mm) ? step.rainfall_mm : null;
  const band = mm === null ? 'none' : rainBand(mm);
  const plantAc = typeof design['HG001-P2-SPP001']?.ac_capacity_w === 'number' ? (design['HG001-P2-SPP001'].ac_capacity_w as number)
    : sol.blocks.reduce((a, b) => a + b.capacity_w, 0);
  return {
    run_id: runId, step: step.step_index,
    rain: mm === null ? null : { mm, band, level: band === 'none' ? 0 : Math.min(1, 0.25 + mm / 15) },
    wind: null,
    river: typeof step.natural_inflow_m3 === 'number' ? rel(step.natural_inflow_m3, norms.inflow) : null,
    spill: rel(step.upper_spill_m3 + step.lower_spill_m3, norms.spill),
    reservoir: Number.isFinite(h.upper_fill) ? Math.min(1, h.upper_fill) : null,
    turbines: h.units.map(u => ({ code: u.code, load: Math.min(1, u.load), running: u.status === 'running' && u.power_w > 0 })),
    penstock: Math.min(1, h.penstock_load),
    inverter: rel(sol.ac_w, plantAc),
    transformers: [sub.main, ...sub.distribution].map(t => ({ code: t.code, loading: Math.min(1.2, Math.max(0, t.loading)), energised: !t.out && !sub.gridOutage })),
    returnPumps: p.pumps.map(u => ({ code: u.code, load: Math.min(1, u.load), running: u.status === 'running' && u.power_w > 0 && u.flow_m3_s > 0 })),
    distributionPumping: rel(pumping(step), norms.pumping),
    delivery: rel(sumDelivered(step), norms.delivered),
    tankRelease: rel(release(step), norms.release),
  };
}
