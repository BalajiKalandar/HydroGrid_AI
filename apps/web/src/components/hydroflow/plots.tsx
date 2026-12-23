import { useEffect, useMemo, useRef, useState } from 'react';
import type { HillChart, HfCase, Plane, Prediction } from './data.ts';

/** Perceptually ordered sequential (viridis-like) and diverging (blue-white-red) maps. */
const VIRIDIS = ['#440154', '#472c7a', '#3b518b', '#2c718e', '#21908d', '#27ad81', '#5cc863', '#aadc32', '#fde725'];
const DIVERGING = ['#2166ac', '#4393c3', '#92c5de', '#d1e5f0', '#f7f7f7', '#fddbc7', '#f4a582', '#d6604d', '#b2182b'];
const hex = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
export function colour(t: number, map: 'seq' | 'div' = 'seq'): [number, number, number] {
  const stops = map === 'seq' ? VIRIDIS : DIVERGING;
  const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
  const a = hex(stops[i]), b = hex(stops[i + 1]);
  return [0, 1, 2].map(k => Math.round(a[k] + (b[k] - a[k]) * f)) as [number, number, number];
}
const css = (c: number[]) => `rgb(${c[0]},${c[1]},${c[2]})`;

export function ColourBar({ min, max, map = 'seq', label, fmt = (v: number) => v.toFixed(0) }:
  { min: number; max: number; map?: 'seq' | 'div'; label: string; fmt?: (v: number) => string }) {
  const stops = Array.from({ length: 11 }, (_, i) => `${css(colour(i / 10, map))} ${i * 10}%`).join(',');
  return (
    <div className="flex items-center gap-2 text-[11px] text-ink-3">
      <span className="tabular-nums">{fmt(min)}</span>
      <div className="h-2 w-40 rounded" style={{ background: `linear-gradient(90deg, ${stops})` }} />
      <span className="tabular-nums">{fmt(max)}</span>
      <span>{label}</span>
    </div>
  );
}

function useCanvas(draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void, deps: unknown[]) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el || !size.w) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    el.width = size.w * dpr; el.height = size.h * dpr;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    draw(ctx, size.w, size.h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, ...deps]);
  return ref;
}

export type PlaneField = 'p_pa' | 'w_m_s' | 'c_m_s';
/** Blade-to-blade plane of a CFD solution in conformal coordinates (θ across, m' down: flow runs top to bottom),
 * periodic passage replicated `copies` times. */
export function PlaneView({ plane, field, blades, copies = 3, vectors = true, range, blade }:
  { plane: Plane; field: PlaneField; blades: number; copies?: number; vectors?: boolean; range: [number, number]; blade?: [number, number] }) {
  const ref = useCanvas((ctx, W, H) => {
    const v = plane[field];
    const Ni = plane.m.length, Nj = plane.m[0].length;
    // Conformal (angle-preserving) blade-to-blade map: m' = integral dm / r, theta = (r theta) / r. The blade pitch is the
    // constant 2 pi / Z, so periodic copies tile exactly. Without r (older exports) fall back to (m, r theta).
    const R = plane.r;
    const m = R ? plane.m.map((row, i) => row.map((_, j) => {
      let s = 0;
      for (let a = 1; a <= i; a++) s += (plane.m[a][j] - plane.m[a - 1][j]) * 2 / (R[a][j] + R[a - 1][j]);
      return s;
    })) : plane.m;
    const y = R ? plane.rtheta.map((row, i) => row.map((t, j) => t / R[i][j])) : plane.rtheta;
    const pitch = () => (R ? 2 * Math.PI / blades : 0);
    const reps = R ? Array.from({ length: copies }, (_, k) => k - Math.floor(copies / 2)) : [0];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < Ni; i++) for (let j = 0; j < Nj; j++) for (const n of reps) {
      const yy = y[i][j] + n * pitch();
      x0 = Math.min(x0, m[i][j]); x1 = Math.max(x1, m[i][j]); y0 = Math.min(y0, yy); y1 = Math.max(y1, yy);
    }
    // screen x <- theta (y0..y1), screen y <- m' (x0..x1, downstream down), equal scaling (angles preserved)
    const pad = 8, s = Math.min((W - 2 * pad) / (y1 - y0), (H - 2 * pad) / (x1 - x0));
    const ox = (W - (y1 - y0) * s) / 2;
    const P = (mm: number, tt: number): [number, number] => [ox + (tt - y0) * s, pad + (mm - x0) * s];
    const [lo, hi] = range, map = 'seq';
    for (const n of reps) {
      for (let i = 0; i < Ni - 1; i++) for (let j = 0; j < Nj - 1; j++) {
        const val = (v[i][j] + v[i + 1][j] + v[i + 1][j + 1] + v[i][j + 1]) / 4;
        ctx.fillStyle = css(colour((val - lo) / (hi - lo || 1), map));
        ctx.beginPath();
        const pts: [number, number][] = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
        pts.forEach(([a, b], k) => { const [px, py] = P(m[a][b], y[a][b] + n * pitch()); if (k) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
        ctx.closePath(); ctx.fill(); ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 0.6; ctx.stroke();
      }
      if (blade) {   // blade camber line: the j = 0 boundary (half a cell below the first cell centre), LE..TE
        ctx.strokeStyle = '#0b1220'; ctx.lineWidth = 2.5; ctx.beginPath();
        for (let i = blade[0]; i <= Math.min(blade[1], Ni - 1); i++) {
          const yb = y[i][0] - (y[i][1] - y[i][0]) / 2 + n * pitch();
          const [px, py] = P(m[i][0], yb); if (i === blade[0]) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      if (vectors) {
        ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 1;
        const wm = plane.w_m_component, wt = plane.w_theta_component;
        let wmax = 1e-9;
        for (let i = 0; i < Ni; i++) for (let j = 0; j < Nj; j++) wmax = Math.max(wmax, Math.hypot(wm[i][j], wt[i][j]));
        const L = 14 / wmax;
        for (let i = 1; i < Ni; i += Math.max(1, Math.round(Ni / 22))) for (let j = 1; j < Nj; j += Math.max(1, Math.round(Nj / 6))) {
          const [px, py] = P(m[i][j], y[i][j] + n * pitch()), dx = wt[i][j] * L, dy = wm[i][j] * L;
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + dx, py + dy); ctx.stroke();
          const a = Math.atan2(dy, dx);
          ctx.beginPath(); ctx.moveTo(px + dx, py + dy);
          ctx.lineTo(px + dx - 4 * Math.cos(a - 0.4), py + dy - 4 * Math.sin(a - 0.4));
          ctx.lineTo(px + dx - 4 * Math.cos(a + 0.4), py + dy - 4 * Math.sin(a + 0.4)); ctx.closePath();
          ctx.fillStyle = 'rgba(255,255,255,0.75)'; ctx.fill();
        }
      }
    }
  }, [plane, field, blades, copies, vectors, range[0], range[1], blade?.[0], blade?.[1]]);
  return <canvas ref={ref} className="h-[340px] w-full rounded-md bg-[#0b1220]" role="img"
    aria-label={`Blade-to-blade plane at ${Math.round(plane.span * 100)} % span, ${field}`} />;
}

/** Meridional (r, z) view: circumferentially averaged field on the hub-to-shroud grid. */
export function MeridionalView({ r, z, v, range, map = 'seq' }: { r: number[][]; z: number[][]; v: number[][]; range: [number, number]; map?: 'seq' | 'div' }) {
  const ref = useCanvas((ctx, W, H) => {
    const Ni = r.length, Nk = r[0].length;
    const xs = r.flat(), zs = z.flat();
    const x0 = 0, x1 = Math.max(...xs) * 1.05, z0 = Math.min(...zs), z1 = Math.max(...zs);
    const pad = 10, s = Math.min((W - 2 * pad) / (x1 - x0), (H - 2 * pad) / (z1 - z0));
    const X = (a: number) => pad + (a - x0) * s, Y = (b: number) => pad + (z1 - b) * s;
    for (let i = 0; i < Ni - 1; i++) for (let k = 0; k < Nk - 1; k++) {
      const val = (v[i][k] + v[i + 1][k] + v[i + 1][k + 1] + v[i][k + 1]) / 4;
      ctx.fillStyle = css(colour((val - range[0]) / (range[1] - range[0] || 1), map));
      ctx.beginPath(); ctx.moveTo(X(r[i][k]), Y(z[i][k])); ctx.lineTo(X(r[i + 1][k]), Y(z[i + 1][k]));
      ctx.lineTo(X(r[i + 1][k + 1]), Y(z[i + 1][k + 1])); ctx.lineTo(X(r[i][k + 1]), Y(z[i][k + 1])); ctx.closePath();
      ctx.fill(); ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 0.6; ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(X(0), pad); ctx.lineTo(X(0), H - pad); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.font = '11px system-ui'; ctx.fillText('axis', X(0) + 4, pad + 10);
  }, [r, z, v, range[0], range[1], map]);
  return <canvas ref={ref} className="h-[340px] w-full rounded-md bg-[#0b1220]" role="img" aria-label="Meridional circumferential average" />;
}

/** Simple line chart (SVG) for blade loading, histories and residuals. */
export function LinePlot({ series, xLabel, yLabel, log = false, height = 220 }:
  { series: { name: string; x: number[]; y: number[]; color: string; dashed?: boolean }[]; xLabel: string; yLabel: string; log?: boolean; height?: number }) {
  const W = 560, H = height, L = 52, B = 30, T = 10, R = 10;
  const tf = (v: number) => (log ? Math.log10(Math.max(v, 1e-12)) : v);
  const xs = series.flatMap(s => s.x), ys = series.flatMap(s => s.y.map(tf)).filter(Number.isFinite);
  if (!xs.length || !ys.length) return null;
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const X = (v: number) => L + ((v - x0) / (x1 - x0 || 1)) * (W - L - R), Y = (v: number) => T + (1 - (tf(v) - y0) / (y1 - y0 || 1)) * (H - T - B);
  const ticks = (a: number, b: number) => Array.from({ length: 5 }, (_, i) => a + (b - a) * i / 4);
  const fmt = (v: number) => (log ? `1e${v.toFixed(0)}` : Math.abs(v) >= 1e4 ? `${(v / 1e3).toFixed(0)}k` : Math.abs(v) < 10 ? v.toFixed(2) : v.toFixed(0));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${yLabel} vs ${xLabel}`}>
      {ticks(y0, y1).map((v, i) => <g key={i}><line x1={L} x2={W - R} y1={T + (1 - i / 4) * (H - T - B)} y2={T + (1 - i / 4) * (H - T - B)} stroke="currentColor" className="text-line" />
        <text x={L - 6} y={T + (1 - i / 4) * (H - T - B) + 4} textAnchor="end" className="fill-ink-3 text-[10px]">{fmt(v)}</text></g>)}
      {ticks(x0, x1).map((v, i) => <text key={i} x={X(v)} y={H - B + 14} textAnchor="middle" className="fill-ink-3 text-[10px]">{fmt(v)}</text>)}
      <text x={(L + W) / 2} y={H - 2} textAnchor="middle" className="fill-ink-3 text-[10px]">{xLabel}</text>
      <text x={10} y={H / 2} transform={`rotate(-90 10 ${H / 2})`} textAnchor="middle" className="fill-ink-3 text-[10px]">{yLabel}</text>
      {series.map(s => <polyline key={s.name} fill="none" stroke={s.color} strokeWidth={1.6} strokeDasharray={s.dashed ? '5 4' : undefined}
        points={s.x.map((x, i) => `${X(x)},${Y(s.y[i])}`).join(' ')}><title>{s.name}</title></polyline>)}
      <g>{series.map((s, i) => <g key={s.name} transform={`translate(${L + 8 + i * 120},${T + 4})`}>
        <line x1={0} x2={14} y1={4} y2={4} stroke={s.color} strokeWidth={2} strokeDasharray={s.dashed ? '4 3' : undefined} />
        <text x={18} y={8} className="fill-ink-2 text-[10px]">{s.name}</text></g>)}</g>
    </svg>
  );
}

/** Marching squares on a regular grid: iso-line segments of z at level c. */
function isoSegments(z: number[][], c: number): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  for (let i = 0; i < z.length - 1; i++) for (let j = 0; j < z[0].length - 1; j++) {
    const v = [z[i][j], z[i + 1][j], z[i + 1][j + 1], z[i][j + 1]];
    if (v.some(a => !Number.isFinite(a))) continue;
    const P: [number, number][] = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
    const cross: [number, number][] = [];
    for (let e = 0; e < 4; e++) {
      const a = v[e], b = v[(e + 1) % 4];
      if ((a < c) !== (b < c)) { const t = (c - a) / (b - a); const p = P[e], q = P[(e + 1) % 4]; cross.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    }
    for (let k = 0; k + 1 < cross.length; k += 2) out.push([cross[k][0], cross[k][1], cross[k + 1][0], cross[k + 1][1]]);
  }
  return out;
}

/**
 * Hill chart from the surrogate: runner hydraulic efficiency over (Q, guide-vane opening), out-of-distribution region
 * hatched, constant-runner-head iso-lines, CFD training points and an optional candidate. Axes switch to unit quantities
 * n11 = n·D/√H and Q11 = Q/(D²·√H) (D = runner outlet diameter) where each grid point becomes a scatter marker.
 */
export function HillChartView({ hill, cases, candidate, baseline, unitAxes, diameter, speed }:
  { hill: HillChart; cases: HfCase[]; candidate?: Prediction | null; baseline?: Prediction | null; unitAxes: boolean; diameter: number; speed: number }) {
  const Q = hill.flow_m3_s, O = hill.opening;
  const grid = useMemo(() => Q.map((_, i) => O.map((_, j) => hill.grid[i * O.length + j])), [hill, Q, O]);
  const eta = grid.map(r => r.map(p => p.runner_efficiency));
  const feasible = hill.grid.filter(p => !p.out_of_distribution).map(p => p.runner_efficiency).filter(Number.isFinite);
  const lo = Math.max(0.5, Math.min(...feasible)), hi = Math.min(1, Math.max(...feasible));
  const n11 = (p: { runner_head_m: number }) => speed * diameter / Math.sqrt(Math.max(p.runner_head_m, 1e-6));
  const q11 = (p: { flow_m3_s: number; runner_head_m: number }) => p.flow_m3_s / (diameter ** 2 * Math.sqrt(Math.max(p.runner_head_m, 1e-6)));
  const pts = hill.grid.filter(p => !p.out_of_distribution);
  const ux = pts.map(q11), uy = pts.map(n11);
  const ref = useCanvas((ctx, W, H) => {
    const L = 48, B = 34, T = 10, R = 10;
    let X: (p: { flow_m3_s: number; opening: number; runner_head_m: number }) => number, Y: typeof X;
    if (!unitAxes) {
      X = p => L + (p.flow_m3_s - Q[0]) / (Q[Q.length - 1] - Q[0]) * (W - L - R);
      Y = p => T + (1 - (p.opening - O[0]) / (O[O.length - 1] - O[0])) * (H - T - B);
      const cw = (W - L - R) / (Q.length - 1), ch = (H - T - B) / (O.length - 1);
      for (let i = 0; i < Q.length; i++) for (let j = 0; j < O.length; j++) {
        const p = grid[i][j];
        const cx = X(p) - cw / 2, cy = Y(p) - ch / 2;
        if (p.out_of_distribution) {
          ctx.fillStyle = '#1c2433'; ctx.fillRect(cx, cy, cw + 0.5, ch + 0.5);
          ctx.strokeStyle = '#3a475c'; ctx.beginPath(); ctx.moveTo(cx, cy + ch); ctx.lineTo(cx + cw, cy); ctx.stroke();
        } else {
          ctx.fillStyle = css(colour((p.runner_efficiency - lo) / (hi - lo || 1))); ctx.fillRect(cx, cy, cw + 0.5, ch + 0.5);
        }
      }
      // constant runner-head lines (where operating at a site head lands)
      const head = grid.map(r => r.map(p => (p.out_of_distribution ? NaN : p.runner_head_m)));
      const hs = pts.map(p => p.runner_head_m);
      const h0 = Math.ceil(Math.min(...hs) / 5) * 5, h1 = Math.floor(Math.max(...hs) / 5) * 5;
      ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1; ctx.font = '10px system-ui'; ctx.fillStyle = 'rgba(255,255,255,0.85)';
      for (let h = h0; h <= h1; h += 5) {
        const segs = isoSegments(head, h);
        const gx = (i: number) => L + i / (Q.length - 1) * (W - L - R), gy = (j: number) => T + (1 - j / (O.length - 1)) * (H - T - B);
        segs.forEach(([a, b, c, d]) => { ctx.beginPath(); ctx.moveTo(gx(a), gy(b)); ctx.lineTo(gx(c), gy(d)); ctx.stroke(); });
        if (segs.length) { const s = segs[Math.floor(segs.length / 2)]; ctx.fillText(`H ${h} m`, gx(s[0]) + 3, gy(s[1]) - 3); }
      }
      // efficiency iso-lines
      ctx.strokeStyle = 'rgba(0,0,0,0.45)'; ctx.setLineDash([3, 3]);
      for (let e = Math.ceil(lo * 50) / 50; e < hi; e += 0.02) {
        const gx = (i: number) => L + i / (Q.length - 1) * (W - L - R), gy = (j: number) => T + (1 - j / (O.length - 1)) * (H - T - B);
        isoSegments(eta.map((r, i) => r.map((v, j) => (grid[i][j].out_of_distribution ? NaN : v))), e)
          .forEach(([a, b, c, d]) => { ctx.beginPath(); ctx.moveTo(gx(a), gy(b)); ctx.lineTo(gx(c), gy(d)); ctx.stroke(); });
      }
      ctx.setLineDash([]);
    } else {
      const x0 = Math.min(...ux), x1 = Math.max(...ux), y0 = Math.min(...uy), y1 = Math.max(...uy);
      X = p => L + (q11(p) - x0) / (x1 - x0 || 1) * (W - L - R);
      Y = p => T + (1 - (n11(p) - y0) / (y1 - y0 || 1)) * (H - T - B);
      for (const p of pts) { ctx.fillStyle = css(colour((p.runner_efficiency - lo) / (hi - lo || 1))); ctx.beginPath(); ctx.arc(X(p), Y(p), 3.2, 0, 7); ctx.fill(); }
    }
    // axes labels
    ctx.fillStyle = '#8fa1b6'; ctx.font = '11px system-ui';
    ctx.fillText(unitAxes ? 'Q11 = Q / (D² √H)  [m^0.5/s]' : 'Discharge Q per unit [m³/s]', W / 2 - 70, H - 6);
    ctx.save(); ctx.translate(12, H / 2 + 50); ctx.rotate(-Math.PI / 2);
    ctx.fillText(unitAxes ? 'n11 = n D / √H  [rpm·m^0.5]' : 'Guide-vane opening (synthetic calibration)', 0, 0); ctx.restore();
    if (!unitAxes) {
      ctx.fillStyle = '#8fa1b6'; ctx.font = '10px system-ui';
      [Q[0], (Q[0] + Q[Q.length - 1]) / 2, Q[Q.length - 1]].forEach(q => ctx.fillText(q.toFixed(1), L + (q - Q[0]) / (Q[Q.length - 1] - Q[0]) * (W - L - R) - 8, H - B + 14));
      [O[0], O[O.length - 1]].forEach(o => ctx.fillText(o.toFixed(2), 18, T + (1 - (o - O[0]) / (O[O.length - 1] - O[0])) * (H - T - B) + 4));
    }
    // CFD points (solved) and candidate/baseline
    for (const c of cases) {
      if (c.status !== 'accepted' || !c.performance) continue;
      const p = { flow_m3_s: c.inputs.flow_m3_s, opening: c.inputs.opening, runner_head_m: c.performance.runner_head_m };
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(X(p), Y(p), 4, 0, 7); ctx.stroke();
    }
    const mark = (p: Prediction | null | undefined, col: string, label: string) => {
      if (!p) return;
      ctx.fillStyle = col; ctx.strokeStyle = '#000'; ctx.beginPath();
      const x = X(p), y = Y(p); ctx.moveTo(x, y - 7); ctx.lineTo(x + 6, y + 5); ctx.lineTo(x - 6, y + 5); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = '11px system-ui'; ctx.fillText(label, x + 8, y + 4);
    };
    mark(baseline, '#9ca3af', 'engine baseline'); mark(candidate, '#f97316', 'candidate');
  }, [hill, cases, candidate, baseline, unitAxes, diameter, speed]);
  return (
    <div className="space-y-2">
      <canvas ref={ref} className="h-[420px] w-full rounded-md bg-[#0b1220]" role="img" aria-label="Surrogate hill chart of runner hydraulic efficiency" />
      <div className="flex flex-wrap items-center gap-4">
        <ColourBar min={lo * 100} max={hi * 100} label="runner hydraulic efficiency (surrogate, %)" fmt={v => v.toFixed(1)} />
        <span className="text-[11px] text-ink-3">○ CFD solved training/verification point · hatched: outside the trained envelope (no prediction shown)</span>
      </div>
    </div>
  );
}
