import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { ChevronLeft, ChevronRight, CloudRain, GitCompareArrows, Pause, Play, Repeat, RotateCcw, SkipForward, TriangleAlert, X } from 'lucide-react';
import { useAnomalies, useSourceIds, useSteps } from '../api.ts';
import { useApp } from '../store.ts';
import { EVENT_CATALOG, type EventType } from '../lib/customEvents.ts';
import { istLabel } from '../lib/format.ts';
import { Badge, IconButton } from './ui.tsx';

const SPEEDS = [0.5, 1, 2, 4, 8];
const SEVERITY_COLOR = { minor: '#fbbf24', moderate: '#f18a59', major: '#f43f5e', critical: '#e11d48' } as const;

/**
 * Signature simulation timeline (U1). One column per simulated hour, drawn from the run's own steps:
 * day/night from simulated plane-of-array irradiance, rainfall bars from the scenario's rainfall, detector-alarm spans
 * by severity, and injected equipment events at their start hour. Drag to scrub; Shift+drag selects a range that
 * playback then loops. Nothing here is interpolated or invented: an hour with no data draws nothing.
 */
export function Timeline() {
  const { runId, step, setStep, playing, setPlaying, speed, setSpeed, comparisonId, forecastMark } = useApp();
  const fmark = forecastMark && forecastMark.runId === runId ? forecastMark : undefined;
  const steps = useSteps(runId);
  const anomalies = useAnomalies(runId);
  const ids = useSourceIds();
  const data = steps.data ?? [];
  const count = data.length;
  const [range, setRange] = useState<[number, number] | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: 'scrub' | 'range'; from: number } | null>(null);
  useEffect(() => { setRange(null); }, [runId]);

  useEffect(() => {
    if (!playing || !count) return;
    const timer = setInterval(() => {
      const cur = useApp.getState().step;
      const [lo, hi] = range ?? [0, count - 1];
      if (cur >= hi) { if (range) setStep(lo, 'loop'); else setPlaying(false); } else setStep(Math.max(lo, cur + 1), cur + 1 >= lo ? 'playback' : 'seek');
    }, 600 / speed);
    return () => clearInterval(timer);
  }, [playing, count, setStep, setPlaying, speed, range]);

  const model = useMemo(() => {
    const maxRain = Math.max(0.1, ...data.map(s => s.rainfall_mm ?? 0));
    const maxPoa = Math.max(1, ...data.map(s => s.poa_w_m2 ?? 0));
    const seen = new Set<string>();
    const failures: { at: number; label: string }[] = [];
    data.forEach((s, i) => (s.active_events ?? []).forEach(e => {
      const key = `${e.event_type}|${e.target_asset_code}|${e.start_offset_h}`;
      if (seen.has(key)) return;
      seen.add(key);
      failures.push({ at: i, label: `${EVENT_CATALOG[e.event_type as EventType]?.label ?? e.event_type.replace(/_/g, ' ')} · ${ids[e.target_asset_code] ?? e.target_asset_code} · ${e.duration_h} h` });
    }));
    return {
      cols: data.map(s => ({ rain: (s.rainfall_mm ?? 0) / maxRain, sun: (s.poa_w_m2 ?? 0) / maxPoa, midnight: s.hour_ist === 0 })),
      failures,
      alarms: (anomalies.data ?? []).map(a => ({ from: a.start_step, to: Math.min(a.end_step, count - 1), color: SEVERITY_COLOR[a.severity], label: `${a.severity} ${a.category.replace(/_/g, ' ')} · ${ids[a.asset_code] ?? a.asset_code}` })),
      days: data.flatMap((s, i) => (s.hour_ist === 0 || i === 0 ? [{ at: i, label: new Date(s.timestamp_utc).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }) }] : [])),
    };
  }, [data, anomalies.data, count, ids]);

  if (!count) return null;
  const at = Math.min(step, count - 1);
  const s = data[at];
  const pct = (i: number) => `${(i / count) * 100}%`;
  const width = `${100 / count}%`;
  const hourAt = (e: RPointerEvent) => {
    const r = track.current!.getBoundingClientRect();
    return Math.max(0, Math.min(count - 1, Math.floor(((e.clientX - r.left) / r.width) * count)));
  };
  const onDown = (e: RPointerEvent<HTMLDivElement>) => {
    const h = hourAt(e);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { mode: e.shiftKey ? 'range' : 'scrub', from: h };
    if (e.shiftKey) setRange([h, h]); else setStep(h);
  };
  const onMove = (e: RPointerEvent<HTMLDivElement>) => {
    const h = hourAt(e);
    setHover(h);
    if (!drag.current) return;
    if (drag.current.mode === 'scrub') setStep(h);
    else setRange([Math.min(drag.current.from, h), Math.max(drag.current.from, h)]);
  };
  const onUp = () => {
    if (drag.current?.mode === 'range' && range && range[0] === range[1]) setRange(null);
    else if (drag.current?.mode === 'range' && range) setStep(range[0]);
    drag.current = null;
  };
  const hv = hover != null ? data[hover] : null;
  const hoverAlarms = hover != null ? model.alarms.filter(a => a.from <= hover && hover <= a.to) : [];
  const hoverFailures = hover != null ? model.failures.filter(f => f.at === hover) : [];
  const atRain = s.rainfall_mm ?? 0;

  return (
    <div className="glass-strong z-20 shrink-0 border-t border-line px-3 py-2 md:px-4">
      <div className="flex items-center gap-2 md:gap-3">
        <div className="flex items-center gap-0.5">
          <IconButton label="Restart from hour 1" icon={RotateCcw} size={14} onClick={() => setStep(range?.[0] ?? 0, 'replay')} />
          <IconButton label="Previous hour" icon={ChevronLeft} onClick={() => setStep(Math.max(0, at - 1))} />
          <button aria-label={playing ? 'Pause' : 'Play'} onClick={() => { if (at >= (range?.[1] ?? count - 1)) setStep(range?.[0] ?? 0, 'replay'); setPlaying(!playing); }}
            className={`mx-0.5 grid h-9 w-9 place-items-center rounded-full bg-gradient-to-b from-accent to-accent-strong text-white shadow-[0_0_18px_-4px_var(--glow)] transition-transform hover:scale-105 ${playing ? 'hg-ring-accent' : ''}`}>
            {playing ? <Pause size={15} /> : <Play size={15} className="ml-0.5" />}
          </button>
          <IconButton label="Next hour" icon={ChevronRight} onClick={() => setStep(Math.min(count - 1, at + 1))} />
          <IconButton className="hidden sm:grid" label="Last hour" icon={SkipForward} size={14} onClick={() => setStep(count - 1)} />
        </div>
        <div className="hidden items-center rounded-lg border border-line bg-panel-2/70 p-0.5 sm:flex" role="radiogroup" aria-label="Playback speed">
          {SPEEDS.map(v => (
            <button key={v} role="radio" aria-checked={speed === v} onClick={() => setSpeed(v)}
              className={`rounded-md px-1.5 py-0.5 font-mono text-[10.5px] ${speed === v ? 'bg-accent/20 text-accent' : 'text-ink-3 hover:text-ink'}`}>{v}×</button>
          ))}
        </div>

        <div className="relative min-w-0 flex-1">
          {/* day labels */}
          <div className="relative mb-0.5 hidden h-3 text-[9.5px] text-ink-3 sm:block" aria-hidden>
            {model.days.map(d => <span key={d.at} className="absolute top-0 -translate-x-0 whitespace-nowrap pl-1" style={{ left: pct(d.at) }}>{d.label}</span>)}
          </div>
          <div ref={track} role="slider" tabIndex={0} aria-label="Simulation hour" aria-valuemin={1} aria-valuemax={count} aria-valuenow={at + 1}
            aria-valuetext={`Hour ${at + 1} of ${count}, ${istLabel(s.timestamp_utc)}`}
            onKeyDown={e => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); setStep(Math.min(count - 1, at + 1)); }
              else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); setStep(Math.max(0, at - 1)); }
              else if (e.key === 'PageUp') setStep(Math.min(count - 1, at + 6));
              else if (e.key === 'PageDown') setStep(Math.max(0, at - 6));
              else if (e.key === 'Home') { e.preventDefault(); setStep(0); }
              else if (e.key === 'End') { e.preventDefault(); setStep(count - 1); }
            }}
            onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => { setHover(null); }}
            className="relative h-11 cursor-ew-resize touch-none select-none overflow-hidden rounded-lg border border-line bg-panel-2/60">
            {/* day / night: column brightness follows simulated irradiance */}
            {model.cols.map((c, i) => (
              <div key={i} className="absolute inset-y-0" style={{ left: pct(i), width, background: c.sun > 0 ? `rgb(251 191 36 / ${0.05 + c.sun * 0.2})` : 'rgb(30 58 95 / 0.25)' }}>
                {c.midnight && <span className="absolute inset-y-0 left-0 w-px bg-line-strong" />}
                {c.rain > 0 && <span className="absolute left-[15%] top-0 w-[70%] rounded-b-sm bg-sky-400/80" style={{ height: `${Math.max(8, c.rain * 46)}%` }} />}
              </div>
            ))}
            {/* selected range */}
            {range && <div className="absolute inset-y-0 border-x-2 border-accent bg-accent/12" style={{ left: pct(range[0]), width: pct(range[1] - range[0] + 1) }} />}
            {/* detector alarm spans, stacked by severity at the bottom */}
            {model.alarms.map((a, i) => (
              <div key={i} className="absolute bottom-0.5 h-1.5 rounded-full opacity-90" style={{ left: pct(a.from), width: `max(3px, ${((a.to - a.from + 1) / count) * 100}%)`, background: a.color, bottom: `${2 + (i % 3) * 3}px` }} />
            ))}
            {/* U6 forecast boundary: hours after the cutoff are the look-ahead horizon (predicted inputs, not the run). */}
            {fmark && fmark.asOf < count - 1 && <div className="pointer-events-none absolute inset-y-0 border-l-2 border-dashed border-violet-400"
              style={{ left: pct(fmark.asOf + 1), width: pct(Math.min(fmark.horizon, count - fmark.asOf - 1)), background: 'repeating-linear-gradient(135deg, rgb(167 139 250 / 0.16) 0 5px, transparent 5px 10px)' }}
              title={`Forecast issued at end of hour ${fmark.asOf + 1}: next ${fmark.horizon} h are predicted inputs`} />}
            {/* injected equipment events */}
            {model.failures.map((f, i) => (
              <div key={i} className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 text-amber-300" style={{ left: `calc(${pct(f.at)} + ${50 / count}%)` }} aria-hidden>
                <TriangleAlert size={12} strokeWidth={2.5} className="drop-shadow" />
              </div>
            ))}
            {/* playhead */}
            <div className="pointer-events-none absolute inset-y-0" style={{ left: pct(at), width }}>
              <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-accent shadow-[0_0_10px_var(--glow)]" />
              <div className="absolute -top-px left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 bg-accent" />
            </div>
            {hover != null && hover !== at && <div className="pointer-events-none absolute inset-y-0 w-px bg-ink/40" style={{ left: `calc(${pct(hover)} + ${50 / count}%)` }} />}
          </div>
          {hv && (
            <div className="pointer-events-none absolute bottom-full z-30 mb-2 w-56 -translate-x-1/2 rounded-lg border border-line-strong bg-panel p-2 text-[11px] shadow-xl"
              style={{ left: `clamp(7rem, calc(${pct(hover!)} + ${50 / count}%), calc(100% - 7rem))` }}>
              <div className="font-medium text-ink">Hour {hover! + 1} · <span className="font-mono">{istLabel(hv.timestamp_utc)}</span></div>
              <div className="mt-0.5 text-ink-3">Rain {(hv.rainfall_mm ?? 0).toFixed(1)} mm · irradiance {Math.round(hv.poa_w_m2 ?? 0)} W/m²</div>
              {hoverFailures.map((f, i) => <div key={i} className="text-amber-300">▲ {f.label}</div>)}
              {hoverAlarms.slice(0, 3).map((a, i) => <div key={i} style={{ color: a.color }}>● {a.label}</div>)}
              {hoverAlarms.length > 3 && <div className="text-ink-3">+{hoverAlarms.length - 3} more alarms</div>}
            </div>
          )}
        </div>

        <div className="hidden w-60 shrink-0 text-right leading-tight lg:block">
          <div className="font-display text-[15px] font-semibold tabular-nums text-ink">Hour {at + 1}<span className="text-ink-3">/{count}</span></div>
          <div className="font-mono text-[10.5px] tabular-nums text-ink-3">{istLabel(s.timestamp_utc)}</div>
          <div className="mt-0.5 flex justify-end gap-1.5 text-[10px] text-ink-3">
            {atRain > 0 && <span className="inline-flex items-center gap-1 text-sky-300"><CloudRain size={11} />{atRain.toFixed(1)} mm</span>}
            {range && <span className="inline-flex items-center gap-1 text-accent"><Repeat size={11} />{range[0] + 1}–{range[1] + 1}
              <button className="hover:text-ink" aria-label="Clear selected range" onClick={() => setRange(null)}><X size={11} /></button></span>}
            {comparisonId && <Badge tone="violet" title="Comparison views follow this hour"><GitCompareArrows size={10} />synced</Badge>}
          </div>
        </div>
        <div className="font-mono text-[11px] tabular-nums text-ink-2 lg:hidden">{at + 1}/{count}</div>
      </div>
      <div className="mt-1 hidden items-center gap-3 pl-[17.5rem] text-[9.5px] text-ink-3 2xl:flex" aria-hidden>
        <span className="flex items-center gap-1"><i className="h-2 w-3 rounded-sm bg-amber-300/30" />daylight (simulated irradiance)</span>
        <span className="flex items-center gap-1"><i className="h-2 w-1.5 rounded-sm bg-sky-400/80" />rainfall</span>
        <span className="flex items-center gap-1"><i className="h-1.5 w-3 rounded-full bg-crit" />detector alarm</span>
        <span className="flex items-center gap-1 text-amber-300"><TriangleAlert size={10} />injected equipment event</span>
        {fmark && <span className="flex items-center gap-1 text-violet-300"><i className="h-2 w-3 rounded-sm border-l-2 border-dashed border-violet-400 bg-violet-400/20" />forecast horizon (from hour {fmark.asOf + 1})</span>}
        <span>Shift + drag selects a range to loop</span>
      </div>
    </div>
  );
}
