/**
 * U5 phase analytics. Every number here is a field of the engine step (calculated, synthetic); geometry of the sections
 * and flow diagrams is schematic and labelled as such. Nothing is interpolated, estimated or invented on the client.
 */
import { useMemo } from 'react';
import { ENTITY, STATUS } from '../lib/palette.ts';
import { m3, mcm, mw, pct } from '../lib/format.ts';
import type { Step } from '../lib/types.ts';
import { useApp } from '../store.ts';
import { useReducedMotion } from '../lib/visibility.ts';

/** SVG SMIL animation that is dropped entirely under reduced motion. */
function Anim(props: { attributeName: string; from?: string; to?: string; values?: string; dur: string; repeatCount: string }) {
  return useReducedMotion() ? null : <animate {...props} />;
}

type Rec = Record<string, unknown>;
const num = (s: Step, k: string) => { const v = (s as unknown as Rec)[k]; return typeof v === 'number' && Number.isFinite(v) ? v : 0; };

/* ───────────────────────── Phase 1 ───────────────────────── */

export interface ReservoirState { label: string; storage: number; level: number; capacity?: number; spill: number; color: string; min: number; max: number; minLevel: number; maxLevel: number }

/** Engine-reported reservoir state at the selected hour plus the run's level envelope. */
export function reservoirStates(steps: Step[], current: Step, capacities: { upper?: number; lower?: number }): ReservoirState[] {
  const mk = (label: string, sKey: 'upper_storage_end_m3' | 'lower_storage_end_m3', lKey: 'upper_level_end_m' | 'lower_level_end_m', spill: number, color: string, capacity?: number): ReservoirState => {
    const st = steps.map(s => s[sKey]), lv = steps.map(s => s[lKey]);
    return { label, storage: current[sKey], level: current[lKey], capacity, spill, color, min: Math.min(...st), max: Math.max(...st), minLevel: Math.min(...lv), maxLevel: Math.max(...lv) };
  };
  return [mk('Upper reservoir', 'upper_storage_end_m3', 'upper_level_end_m', current.upper_spill_m3, ENTITY.upper, capacities.upper),
    mk('Lower reservoir', 'lower_storage_end_m3', 'lower_level_end_m', current.lower_spill_m3, ENTITY.lower, capacities.lower)];
}

/** Flood / drought indicators derived only from engine storage, spill and the operating thresholds the engine applies. */
export function hydroIndicators(current: Step, upperCapacity?: number) {
  const out: { label: string; tone: 'good' | 'warn' | 'bad' | 'muted'; detail: string }[] = [];
  const up = current.upper_storage_end_m3;
  if (current.upper_spill_m3 > 0) out.push({ label: 'Upper spilling', tone: 'bad', detail: `${m3(current.upper_spill_m3)} over the spillway this hour` });
  else if (up >= 90e6) out.push({ label: 'High storage', tone: 'warn', detail: 'above the 90 MCM controlled-release threshold' });
  else if (up <= 20e6) out.push({ label: 'Conservation', tone: 'warn', detail: 'below the 20 MCM conservation threshold' });
  else out.push({ label: 'Upper normal', tone: 'good', detail: upperCapacity ? `${pct(up / upperCapacity)} of registry capacity` : 'within operating band' });
  if (current.lower_spill_m3 > 0) out.push({ label: 'Lower overflow', tone: 'bad', detail: `${m3(current.lower_spill_m3)} to downstream this hour` });
  const short = Object.values(current.supply).reduce((a, s) => a + s.shortfall_m3, 0);
  if (short > 0) out.push({ label: 'Supply shortfall', tone: 'bad', detail: `${m3(short)} undelivered this hour` });
  out.push(current.rainfall_mm > 0 ? { label: 'Rain', tone: 'muted', detail: `${current.rainfall_mm.toFixed(2)} mm on the catchment` } : { label: 'Dry hour', tone: 'muted', detail: 'no catchment rainfall' });
  return out;
}

const TONE: Record<string, string> = { good: 'border-emerald-400/40 bg-emerald-400/10 text-emerald-300', warn: 'border-amber-400/40 bg-amber-400/10 text-amber-300', bad: 'border-red-400/50 bg-red-400/10 text-red-300', muted: 'border-line-strong bg-panel-2 text-ink-2' };
export function IndicatorChips({ items }: { items: ReturnType<typeof hydroIndicators> }) {
  return (
    <div className="flex flex-wrap gap-2" aria-label="Hydrological indicators">
      {items.map(i => <span key={i.label} title={i.detail} className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${TONE[i.tone]}`}><b className="font-semibold">{i.label}</b><span className="opacity-80">· {i.detail}</span></span>)}
    </div>
  );
}

/** Schematic cross-section of both reservoirs: water surface at the engine level, run min/max band, spill marker. */
export function ReservoirSection({ states }: { states: ReservoirState[] }) {
  // Drawing-office style section: hatched earth band under a curved bed, ▽ water-level symbol, dashed run limits,
  // a fill dimension on the left. Shapes are schematic; numbers come from the run.
  const W = 640, H = 236;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full font-mono" role="img" aria-label="Schematic reservoir cross-section">
      <defs>
        <pattern id="hg-earth" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" stroke="var(--color-ink-3)" strokeWidth="1" opacity="0.45" /></pattern>
        <marker id="hg-dim" viewBox="0 0 6 6" refX="3" refY="3" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L6,3 L0,6 Z" fill="var(--color-ink-2)" /></marker>
      </defs>
      {states.map((r, i) => {
        const x0 = i === 0 ? 34 : 352, w = 262, top = i === 0 ? 34 : 78, bottom = 196;
        const depth = bottom - top;
        const full = r.capacity ?? Math.max(r.max, 1);
        const y = (v: number) => bottom - depth * Math.max(0, Math.min(1, v / full));
        const wy = y(Math.max(r.storage, full * 0.02));
        const lo = y(r.min), hi = y(r.max);
        // Bed: a smooth bowl from rim to rim; x at height yy found on the bowl's two flanks.
        const bed = `M${x0},${top} C${x0 + 52},${bottom + 6} ${x0 + w - 52},${bottom + 6} ${x0 + w},${top}`;
        return (
          <g key={r.label}>
            <path d={`${bed} L${x0 + w},${bottom + 22} L${x0},${bottom + 22} Z`} fill="url(#hg-earth)" />
            <clipPath id={`hg-bowl-${i}`}><path d={`${bed} Z`} /></clipPath>
            <g clipPath={`url(#hg-bowl-${i})`}>
              <rect x={x0} y={wy} width={w} height={bottom + 10 - wy} fill={r.color} opacity={0.5}>
                <Anim attributeName="opacity" values="0.46;0.56;0.46" dur="5s" repeatCount="indefinite" />
              </rect>
              {[10, 20].map(d => wy + d < bottom - 6 && <line key={d} x1={x0} x2={x0 + w} y1={wy + d} y2={wy + d} stroke={r.color} strokeWidth={1} opacity={0.6} strokeDasharray="10 6" />)}
              <line x1={x0} x2={x0 + w} y1={wy} y2={wy} stroke={r.color} strokeWidth={2} />
            </g>
            <path d={bed} fill="none" stroke="var(--color-ink-2)" strokeWidth={1.6} />
            {/* run limits */}
            {[hi, lo].map((yy, k) => <line key={k} x1={x0 - 6} x2={x0 + w + 6} y1={yy} y2={yy} stroke="var(--color-ink-3)" strokeDasharray="3 4" strokeWidth={1}><title>{k ? 'run minimum' : 'run maximum'}</title></line>)}
            {/* water level symbol */}
            <path d={`M${x0 + w * 0.68 - 6},${wy - 11} L${x0 + w * 0.68 + 6},${wy - 11} L${x0 + w * 0.68},${wy - 2} Z`} fill="none" stroke="var(--color-ink)" strokeWidth={1.2} />
            <text x={x0 + w * 0.68 + 10} y={wy - 5} fontSize={11} fontWeight={600} fill="var(--color-ink)">{r.level.toFixed(2)} m</text>
            {/* fill dimension */}
            <line x1={x0 - 16} x2={x0 - 16} y1={bottom} y2={wy} stroke="var(--color-ink-2)" strokeWidth={1} markerStart="url(#hg-dim)" markerEnd="url(#hg-dim)" />
            <text x={x0 - 20} y={(bottom + wy) / 2} fontSize={9} fill="var(--color-ink-2)" textAnchor="middle" transform={`rotate(-90 ${x0 - 20} ${(bottom + wy) / 2})`}>{Math.round((r.storage / full) * 100)} %</text>
            {r.spill > 0 && <g><path d={`M${x0 + w},${top} q 16 12 18 40`} fill="none" stroke={ENTITY.spill} strokeWidth={3} strokeDasharray="5 4"><Anim attributeName="stroke-dashoffset" from="18" to="0" dur="0.8s" repeatCount="indefinite" /></path>
              <text x={x0 + w - 4} y={top - 8} textAnchor="end" fontSize={10} fill={ENTITY.spill}>spill {m3(r.spill)}</text></g>}
            <text x={x0} y={top - 14} fontSize={11} fontWeight={600} fill="var(--color-ink)" letterSpacing="0.06em">{r.label.toUpperCase()} · {mcm(r.storage)}</text>
            <text x={x0 + w / 2} y={bottom + 34} textAnchor="middle" fontSize={9} fill="var(--color-ink-3)">run level {r.minLevel.toFixed(1)}–{r.maxLevel.toFixed(1)} m{r.capacity ? ` · capacity ${mcm(r.capacity, 0)}` : ''} · schematic</text>
          </g>
        );
      })}
    </svg>
  );
}

/** Level–storage pairs the engine reported in this run (samples of its approved elevation–storage relationship). */
export function LevelStorage({ steps, step }: { steps: Step[]; step: number }) {
  const W = 300, H = 170, P = 34;
  const panels = [
    { name: 'Upper', c: ENTITY.upper, pts: steps.map(s => [s.upper_storage_end_m3, s.upper_level_end_m] as const) },
    { name: 'Lower', c: ENTITY.lower, pts: steps.map(s => [s.lower_storage_end_m3, s.lower_level_end_m] as const) },
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {panels.map(p => {
        const xs = p.pts.map(q => q[0]), ys = p.pts.map(q => q[1]);
        const [x0, x1] = [Math.min(...xs), Math.max(...xs)], [y0, y1] = [Math.min(...ys), Math.max(...ys)];
        const sx = (v: number) => P + ((v - x0) / (x1 - x0 || 1)) * (W - P - 8), sy = (v: number) => H - 22 - ((v - y0) / (y1 - y0 || 1)) * (H - 36);
        const sorted = [...p.pts].sort((a, b) => a[0] - b[0]);
        const cur = p.pts[Math.min(step, p.pts.length - 1)];
        return (
          <svg key={p.name} viewBox={`0 0 ${W} ${H}`} className="w-full rounded-lg border border-line bg-panel-2" role="img" aria-label={`${p.name} reservoir level against storage`}>
            <text x={8} y={14} fontSize={11} fontWeight={600} fill="var(--color-ink-2)">{p.name} · level vs storage</text>
            <polyline points={sorted.map(q => `${sx(q[0])},${sy(q[1])}`).join(' ')} fill="none" stroke={p.c} strokeWidth={1.5} opacity={0.6} />
            {p.pts.map((q, i) => <circle key={i} cx={sx(q[0])} cy={sy(q[1])} r={2} fill={p.c} opacity={0.55} />)}
            {cur && <><circle cx={sx(cur[0])} cy={sy(cur[1])} r={5} fill="none" stroke="var(--color-accent)" strokeWidth={2} /><text x={W - 8} y={14} textAnchor="end" fontSize={10} fill="var(--color-accent)">{cur[1].toFixed(2)} m</text></>}
            <text x={P} y={H - 6} fontSize={9} fill="var(--color-ink-3)">{mcm(x0)}</text>
            <text x={W - 8} y={H - 6} textAnchor="end" fontSize={9} fill="var(--color-ink-3)">{mcm(x1)}</text>
            <text x={4} y={H - 24} fontSize={9} fill="var(--color-ink-3)">{y0.toFixed(1)}</text>
            <text x={4} y={30} fontSize={9} fill="var(--color-ink-3)">{y1.toFixed(1)}</text>
          </svg>
        );
      })}
    </div>
  );
}

/** Hourly water balance of each reservoir from the engine's own ledger terms; residual is the engine's check. */
export function WaterBalance({ current }: { current: Step }) {
  const rows = [
    { name: 'Upper reservoir', c: ENTITY.upper, d: current.upper_storage_end_m3 - current.upper_storage_start_m3, residual: current.residual_upper_m3,
      ins: [['Natural inflow', num(current, 'natural_inflow_m3'), ENTITY.inflow], ['Direct rain', num(current, 'upper_direct_rain_m3'), ENTITY.rainfall], ['Exposed runoff', num(current, 'upper_exposed_runoff_m3'), ENTITY.rainfall], ['Return pumping arrival', num(current, 'pump_return_arrival_m3'), ENTITY.pump]],
      outs: [['Turbine release', current.turbine_release_m3, ENTITY.hydro], ['Spill', current.upper_spill_m3, ENTITY.spill], ['Evaporation', num(current, 'upper_evaporation_m3'), '#94a3b8'], ['Seepage', num(current, 'upper_seepage_m3'), '#64748b']] },
    { name: 'Lower reservoir', c: ENTITY.lower, d: current.lower_storage_end_m3 - current.lower_storage_start_m3, residual: current.residual_lower_m3,
      ins: [['Turbine + spill arrival', num(current, 'lower_arrival_m3'), ENTITY.hydro], ['Local inflow', num(current, 'lower_local_inflow_m3'), ENTITY.inflow], ['Direct rain', num(current, 'lower_direct_rain_m3'), ENTITY.rainfall], ['Exposed runoff', num(current, 'lower_exposed_runoff_m3'), ENTITY.rainfall]],
      outs: [['Supply withdrawal', current.supply_withdrawal_m3, ENTITY.municipal], ['Return pumping', current.pump_withdrawal_m3, ENTITY.pump], ['Overflow downstream', current.lower_spill_m3, ENTITY.overflow], ['Evaporation', num(current, 'lower_evaporation_m3'), '#94a3b8'], ['Seepage', num(current, 'lower_seepage_m3'), '#64748b']] },
  ] as { name: string; c: string; d: number; residual: number; ins: [string, number, string][]; outs: [string, number, string][] }[];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {rows.map(r => {
        const tin = r.ins.reduce((a, x) => a + x[1], 0), tout = r.outs.reduce((a, x) => a + x[1], 0);
        const scale = Math.max(tin, tout, 1);
        const bar = (items: [string, number, string][]) => (
          <div className="flex h-5 w-full overflow-hidden rounded bg-panel-3">
            {items.filter(x => x[1] > 0).map(([n, v, c]) => <div key={n} style={{ width: `${(v / scale) * 100}%`, background: c }} title={`${n}: ${m3(v)}`} />)}
          </div>
        );
        return (
          <div key={r.name} className="rounded-lg border border-line bg-panel-2 p-3">
            <div className="mb-2 flex items-center justify-between text-[13px]"><span className="font-semibold text-ink"><i className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: r.c }} />{r.name}</span>
              <span className={`tabular-nums ${r.d >= 0 ? 'text-emerald-300' : 'text-amber-300'}`}>Δ storage {r.d >= 0 ? '+' : '−'}{m3(Math.abs(r.d))}</span></div>
            <div className="space-y-1.5 text-[11px] text-ink-3">
              <div className="flex items-center gap-2"><span className="w-10">In</span>{bar(r.ins)}<span className="w-24 text-right tabular-nums text-ink-2">{m3(tin)}</span></div>
              <div className="flex items-center gap-2"><span className="w-10">Out</span>{bar(r.outs)}<span className="w-24 text-right tabular-nums text-ink-2">{m3(tout)}</span></div>
            </div>
            <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] text-ink-3">
              {[...r.ins.map(x => ['+', ...x] as const), ...r.outs.map(x => ['−', ...x] as const)].filter(x => x[2] > 0).map(([sign, n, v, c]) => (
                <li key={n} className="flex items-center justify-between gap-2"><span><i className="mr-1 inline-block h-1.5 w-1.5 rounded-sm" style={{ background: c }} />{n}</span><span className="tabular-nums text-ink-2">{sign}{m3(v)}</span></li>
              ))}
            </ul>
            <div className="mt-2 text-[10.5px] text-ink-3">Engine mass-balance residual {Math.abs(r.residual) < 1e-3 ? '≈ 0' : `${r.residual.toExponential(2)} m³`} (independent check)</div>
          </div>
        );
      })}
    </div>
  );
}

/* ───────────────────────── Phase 2 ───────────────────────── */

/** Hydro vs solar contribution and where generation went (curtailment, clipping) at the selected hour and over the run. */
export function GenerationMix({ steps, current }: { steps: Step[]; current: Step }) {
  const run = useMemo(() => steps.reduce((a, s) => ({ hydro: a.hydro + s.hydro_power_w, solar: a.solar + s.solar_ac_w, ch: a.ch + num(s, 'curtailed_hydro_w'), cs: a.cs + num(s, 'curtailed_solar_w'), clip: a.clip + num(s, 'solar_clipped_w') }), { hydro: 0, solar: 0, ch: 0, cs: 0, clip: 0 }), [steps]);
  const hour = { hydro: current.hydro_power_w, solar: current.solar_ac_w, ch: num(current, 'curtailed_hydro_w'), cs: num(current, 'curtailed_solar_w'), clip: num(current, 'solar_clipped_w') };
  const row = (label: string, v: typeof hour, unit: (x: number) => string) => {
    const total = v.hydro + v.solar;
    const segs: [string, number, string, boolean][] = [['Hydro delivered', v.hydro - v.ch, ENTITY.hydro, false], ['Hydro curtailed', v.ch, ENTITY.hydro, true], ['Solar delivered', v.solar - v.cs, ENTITY.solar, false], ['Solar curtailed', v.cs, ENTITY.solar, true], ['Inverter clipping', v.clip, ENTITY.solarClipped, true]];
    const scale = Math.max(total + v.clip, 1);
    return (
      <div>
        <div className="mb-1 flex justify-between text-[12px]"><span className="font-medium text-ink">{label}</span><span className="tabular-nums text-ink-2">{unit(total)} · hydro {total > 0 ? pct(v.hydro / total) : '—'} / solar {total > 0 ? pct(v.solar / total) : '—'}</span></div>
        <div className="flex h-6 w-full overflow-hidden rounded-md bg-panel-3">
          {segs.filter(s => s[1] > 1).map(([n, val, c, hatched]) => <div key={n} title={`${n}: ${unit(val)}`} style={{ width: `${(val / scale) * 100}%`, background: hatched ? `repeating-linear-gradient(135deg, ${c}55 0 4px, transparent 4px 8px)` : c, borderRight: '1px solid var(--color-panel)' }} />)}
        </div>
      </div>
    );
  };
  return (
    <div className="space-y-3">
      {row('Selected hour', hour, mw)}
      {row('Whole run (MWh)', run, x => `${(x / 1e6).toFixed(1)} MWh`)}
      <div className="flex flex-wrap gap-3 text-[11px] text-ink-3">
        {[['Hydro', ENTITY.hydro], ['Solar', ENTITY.solar]].map(([n, c]) => <span key={n}><i className="mr-1 inline-block h-2 w-2 rounded-sm" style={{ background: c }} />{n}</span>)}
        <span><i className="mr-1 inline-block h-2 w-3 rounded-sm" style={{ background: `repeating-linear-gradient(135deg, #94a3b8 0 2px, transparent 2px 4px)` }} />curtailed or clipped (not delivered)</span>
      </div>
    </div>
  );
}

/** Generation path schematic: water and sunlight to delivered MW, animated only while the engine reports output. */
export function GenerationPath({ current }: { current: Step }) {
  const { step } = useApp();
  const hydroOn = current.hydro_power_w > 0, solarOn = current.solar_ac_w > 0;
  const nodes: { x: number; y: number; t: string; v: string; on: boolean; c: string }[] = [
    { x: 60, y: 50, t: 'Upper reservoir', v: `${current.gross_head_m.toFixed(1)} m gross head`, on: true, c: ENTITY.upper },
    { x: 220, y: 50, t: 'Penstock', v: `${current.hydro_flow_m3_s.toFixed(1)} m³/s`, on: hydroOn, c: ENTITY.hydro },
    { x: 380, y: 50, t: 'Francis units', v: current.hydro_unit_status.join(' / '), on: hydroOn, c: ENTITY.hydro },
    { x: 540, y: 95, t: 'Plant bus', v: mw(current.hydro_power_w + current.solar_ac_w), on: hydroOn || solarOn, c: 'var(--color-accent)' },
    { x: 60, y: 140, t: 'Sunlight (POA)', v: `${current.poa_w_m2.toFixed(0)} W/m²`, on: current.poa_w_m2 > 0, c: ENTITY.solar },
    { x: 220, y: 140, t: 'Floating PV (DC)', v: mw(current.solar_dc_w), on: solarOn, c: ENTITY.solar },
    { x: 380, y: 140, t: 'Inverters (AC)', v: `${mw(current.solar_ac_w)} · clip ${mw(current.solar_clipped_w)}`, on: solarOn, c: ENTITY.solar },
  ];
  const links: [number, number][] = [[0, 1], [1, 2], [2, 3], [4, 5], [5, 6], [6, 3]];
  return (
    <svg viewBox="0 0 640 190" className="w-full" role="img" aria-label={`Generation path at hour ${step}`}>
      {links.map(([a, b]) => {
        const A = nodes[a], B = nodes[b], on = A.on && B.on;
        return <line key={`${a}-${b}`} x1={A.x + 60} y1={A.y} x2={B.x - 60} y2={B.y} stroke={on ? B.c : 'var(--color-line-strong)'} strokeWidth={on ? 3 : 1.5} strokeDasharray={on ? '7 6' : '3 5'} opacity={on ? 0.9 : 0.6}>
          {on && <Anim attributeName="stroke-dashoffset" from="26" to="0" dur="0.9s" repeatCount="indefinite" />}
        </line>;
      })}
      {nodes.map(n => (
        <g key={n.t} opacity={n.on ? 1 : 0.5}>
          <rect x={n.x - 60} y={n.y - 22} width={120} height={44} rx={8} fill="var(--color-panel-2)" stroke={n.on ? n.c : 'var(--color-line-strong)'} />
          <text x={n.x} y={n.y - 4} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--color-ink)">{n.t}</text>
          <text x={n.x} y={n.y + 12} textAnchor="middle" fontSize={10} fill="var(--color-ink-3)">{n.v}</text>
        </g>
      ))}
    </svg>
  );
}

/* ───────────────────────── Phase 3 ───────────────────────── */

const LOAD_LABEL: Record<string, string> = { residential: 'Residential', commercial: 'Commercial', industrial: 'Industrial', agricultural: 'Agricultural', station_auxiliary: 'Station auxiliary', water_infrastructure: 'Water infrastructure', water_distribution_pumping: 'Water distribution pumping', irrigation_pumping: 'Irrigation pumping', return_pump: 'Return pumping' };

/** Active-power flow at the selected hour: sources (hydro, solar, import) → loads, export and losses (engine dispatch). */
export function PowerFlow({ current }: { current: Step }) {
  const srcs: [string, number, string][] = [['Hydro', current.hydro_power_w - num(current, 'curtailed_hydro_w'), ENTITY.hydro], ['Solar', current.solar_ac_w - num(current, 'curtailed_solar_w'), ENTITY.solar], ['Grid import', current.import_w, ENTITY.import]];
  const sinks: [string, number, string, number][] = [
    ...Object.entries(current.load_served_w).filter(([, v]) => v > 1).map(([k, v]) => [LOAD_LABEL[k] ?? k, v, k.includes('pump') ? ENTITY.pump : 'var(--color-ink-3)', current.load_unserved_w[k] ?? 0] as [string, number, string, number]),
    ['Grid export', current.export_w, ENTITY.export, 0], ['Losses', current.losses_w, '#64748b', 0]];
  const sIn = srcs.reduce((a, s) => a + Math.max(0, s[1]), 0), sOut = sinks.reduce((a, s) => a + s[1], 0);
  const W = 760, H = Math.max(220, sinks.length * 26 + 30), total = Math.max(sIn, sOut, 1), span = H - 40;
  let yl = 20, yr = 20;
  const left = srcs.filter(s => s[1] > 1).map(s => { const h = (s[1] / total) * span; const r = { ...{ n: s[0], v: s[1], c: s[2] }, y: yl, h }; yl += h + 6; return r; });
  const right = sinks.filter(s => s[1] > 1 || s[3] > 0).map(s => { const h = Math.max(2, (s[1] / total) * span); const r = { n: s[0], v: s[1], c: s[2], u: s[3], y: yr, h }; yr += h + 6; return r; });
  const bus = { x: 300, y: 20, h: Math.max(yl, yr) - 26 };
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Active power flow at the selected hour">
      {left.map(l => <path key={l.n} d={`M110,${l.y + l.h / 2} C200,${l.y + l.h / 2} 220,${bus.y + bus.h / 2} ${bus.x},${bus.y + bus.h / 2}`} stroke={l.c} strokeWidth={Math.max(2, l.h)} fill="none" opacity={0.35} />)}
      {right.map(r => <path key={r.n} d={`M${bus.x + 14},${bus.y + bus.h / 2} C380,${bus.y + bus.h / 2} 400,${r.y + r.h / 2} 470,${r.y + r.h / 2}`} stroke={r.c} strokeWidth={Math.max(1.5, r.h)} fill="none" opacity={0.3} />)}
      {left.map(l => <g key={l.n}><rect x={20} y={l.y} width={90} height={Math.max(l.h, 3)} rx={3} fill={l.c} /><text x={24} y={l.y + Math.max(l.h, 3) / 2 + 4} fontSize={11} fontWeight={600} fill="#fff">{l.n}</text>
        <text x={115} y={l.y + 10} fontSize={10} fill="var(--color-ink-2)">{mw(l.v)}</text></g>)}
      <rect x={bus.x} y={bus.y} width={14} height={Math.max(bus.h, 10)} rx={3} fill="var(--color-accent)"><title>Plant / 33 kV bus</title></rect>
      {right.map(r => <g key={r.n}><rect x={470} y={r.y} width={8} height={r.h} rx={2} fill={r.c} /><text x={484} y={r.y + r.h / 2 + 4} fontSize={11} fill="var(--color-ink)">{r.n} <tspan fill="var(--color-ink-3)">{mw(r.v)}</tspan>{r.u > 0 && <tspan fill={STATUS.crit}> · {mw(r.u)} unserved</tspan>}</text></g>)}
    </svg>
  );
}

/** Loading gauge for a transformer, from the engine's loading fraction (no temperatures are modelled). */
export function LoadingGauge({ label, fraction, hint }: { label: string; fraction: number; hint?: string }) {
  const f = Math.max(0, fraction), a = Math.min(1.2, f) / 1.2 * Math.PI;
  const color = f >= 1 ? STATUS.crit : f >= 0.8 ? STATUS.warn : STATUS.ok;
  const arc = (t: number) => [60 - 46 * Math.cos(t), 62 - 46 * Math.sin(t)];
  const [ex, ey] = arc(a), [wx, wy] = arc(0.8 / 1.2 * Math.PI), [lx, ly] = arc(1 / 1.2 * Math.PI);
  return (
    <div className="rounded-lg border border-line bg-panel-2 p-2 text-center">
      <svg viewBox="0 0 120 72" className="mx-auto w-36" role="img" aria-label={`${label} loading ${pct(f)}`}>
        <path d="M14 62 A46 46 0 0 1 106 62" fill="none" stroke="var(--color-panel-3)" strokeWidth={9} strokeLinecap="round" />
        <path d={`M14 62 A46 46 0 0 1 ${ex} ${ey}`} fill="none" stroke={color} strokeWidth={9} strokeLinecap="round" />
        <circle cx={wx} cy={wy} r={2} fill={STATUS.warn} /><circle cx={lx} cy={ly} r={2} fill={STATUS.crit} />
        <text x={60} y={58} textAnchor="middle" fontSize={16} fontWeight={700} fill="var(--color-ink)">{pct(f)}</text>
      </svg>
      <div className="text-[12px] font-medium text-ink">{label}</div>
      {hint && <div className="text-[10.5px] text-ink-3">{hint}</div>}
    </div>
  );
}

/* ───────────────────────── Phase 4 ───────────────────────── */

type Stage = { lift_m: number; power_w: number; service: string; category: string; flow_m3_s: number; friction_m: number };

/**
 * Water–energy dependency at the selected hour: pumping power demanded vs served per category (DR-001 dynamic lift),
 * per-zone pumping stages, and whether water delivery was limited. A stage with no served power shows no flow.
 */
export function WaterEnergyLink({ current }: { current: Step }) {
  const stages = ((current as unknown as Rec).pumping_stages ?? {}) as Record<string, Stage>;
  const cats: [string, string, string][] = [['water_distribution_pumping', 'Water distribution pumping', ENTITY.municipal], ['irrigation_pumping', 'Irrigation pumping', ENTITY.agricultural], ['return_pump', 'Return pumping (lower → upper)', ENTITY.pump]];
  const ret = { demand: current.pump_request_w ?? current.load_demand_w.return_pump ?? 0, served: current.pump_power_w };
  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-3">
        {cats.map(([k, label, c]) => {
          const demand = k === 'return_pump' ? ret.demand : current.load_demand_w[k] ?? 0;
          const served = k === 'return_pump' ? ret.served : current.load_served_w[k] ?? 0;
          const frac = demand > 0 ? served / demand : 1;
          return (
            <div key={k} className="rounded-lg border border-line bg-panel-2 p-3">
              <div className="text-[12px] font-medium text-ink"><i className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: c }} />{label}</div>
              <div className="mt-1 font-display text-lg font-semibold tabular-nums text-ink">{mw(served)} <span className="text-xs font-normal text-ink-3">of {mw(demand)} {k === 'return_pump' ? 'requested' : 'needed'}</span></div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-panel-3"><div className="h-full rounded-full" style={{ width: `${Math.min(1, frac) * 100}%`, background: frac < 0.999 ? STATUS.warn : c }} /></div>
              <div className="mt-1 text-[10.5px] text-ink-3">{demand <= 0 ? 'no demand this hour' : frac < 0.999 ? `power-limited: ${pct(frac)} served` : 'fully powered'}</div>
            </div>
          );
        })}
      </div>
      {Object.keys(stages).length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead className="text-[11px] uppercase tracking-wide text-ink-3"><tr><th className="py-1 pr-3">Zone</th><th className="pr-3">Service</th><th className="pr-3">Flow</th><th className="pr-3">Static + friction lift</th><th className="pr-3">Pumping power</th><th>Flow</th></tr></thead>
            <tbody className="tabular-nums text-ink-2">
              {Object.entries(stages).map(([zone, s]) => (
                <tr key={zone} className="border-t border-line">
                  <td className="py-1 pr-3 text-ink">{zone}</td><td className="pr-3 capitalize">{s.service}</td>
                  <td className="pr-3">{(s.flow_m3_s * 3600).toFixed(0)} m³/h</td>
                  <td className="pr-3">{s.lift_m.toFixed(1)} m <span className="text-ink-3">({s.friction_m.toFixed(1)} friction)</span></td>
                  <td className="pr-3">{mw(s.power_w)}</td>
                  <td><FlowDots on={s.flow_m3_s > 0 && s.power_w > 0} color={s.category === 'irrigation_pumping' ? ENTITY.agricultural : ENTITY.municipal} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-[11px] text-ink-3">DR-001: pumping power follows the delivered flow and the dynamic lift from the lower-reservoir stage ({num(current, 'pumping_lower_stage_m').toFixed(2)} m). When pumping power is not served, the engine reduces delivery and service tanks (DR-002) release by gravity; flow animations stop when no power is served.</p>
    </div>
  );
}

function FlowDots({ on, color }: { on: boolean; color: string }) {
  return (
    <svg viewBox="0 0 60 10" className="h-2.5 w-16" aria-label={on ? 'flowing' : 'no flow'}>
      <line x1={0} y1={5} x2={60} y2={5} stroke="var(--color-line-strong)" strokeWidth={2} />
      {on && <line x1={0} y1={5} x2={60} y2={5} stroke={color} strokeWidth={3} strokeDasharray="4 8"><Anim attributeName="stroke-dashoffset" from="24" to="0" dur="0.8s" repeatCount="indefinite" /></line>}
    </svg>
  );
}
