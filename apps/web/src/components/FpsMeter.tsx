import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { usePrefs } from '../lib/preferences.ts';

export const useFps = create<{ on: boolean; toggle: () => void }>(set => ({ on: false, toggle: () => set(s => ({ on: !s.on })) }));

/**
 * U10 performance readout: frames the browser actually presented per second (requestAnimationFrame), the worst frame
 * time in the last second, device pixel ratio and the active quality preset. A measurement tool, not a target.
 */
export function FpsMeter() {
  const on = useFps(s => s.on);
  const quality = usePrefs(s => s.quality);
  const [m, setM] = useState({ fps: 0, worst: 0 });
  useEffect(() => {
    if (!on) return;
    let raf = 0, frames = 0, last = performance.now(), start = last, worst = 0;
    const tick = (t: number) => {
      frames++; worst = Math.max(worst, t - last); last = t;
      if (t - start >= 1000) { setM({ fps: Math.round((frames * 1000) / (t - start)), worst: Math.round(worst) }); frames = 0; worst = 0; start = t; }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [on]);
  if (!on) return null;
  const tone = m.fps >= 50 ? 'text-emerald-300' : m.fps >= 28 ? 'text-amber-300' : 'text-red-300';
  return (
    <div className="pointer-events-none fixed right-3 top-[4.5rem] z-[70] rounded-md border border-line-strong bg-black/70 px-2 py-1 font-mono text-[11px] text-slate-200" aria-live="off" data-fps={m.fps}>
      <span className={tone}>{m.fps} fps</span> · worst {m.worst} ms · dpr {window.devicePixelRatio} · {quality}
    </div>
  );
}
