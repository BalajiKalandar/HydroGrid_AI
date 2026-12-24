/**
 * Storyboard for the 3D opening sequence (pure, unit-tested). Rain falls on the catchment, runoff fills the upper
 * reservoir, hydro and floating solar generate, the substation distributes, water reaches municipal, industrial and
 * agricultural users, and return pumping closes the loop. Timings are presentation seconds, not simulated time.
 */
export type ChapterId = 'clouds' | 'rain' | 'runoff' | 'generate' | 'transmit' | 'supply' | 'return' | 'overview';
export interface Chapter {
  id: ChapterId;
  /** Short title for the caption and the chapter bar. */
  title: string;
  /** Phase owning the chapter (colour), 0 = whole system. */
  phase: 0 | 1 | 2 | 3 | 4;
  duration: number;
  /** Intro audio cue reused from the A-series intro patterns. */
  cue?: 'store' | 'generate' | 'transmit' | 'supply' | 'ready';
  /** Camera position and look-at target at the end of the chapter (world units of the illustrative diorama). */
  camera: [number, number, number];
  target: [number, number, number];
}

export const CHAPTERS: Chapter[] = [
  { id: 'clouds', title: 'Monsoon clouds gather', phase: 0, duration: 2.6, camera: [-4, 50, 8], target: [-10, 18, -20] },
  { id: 'rain', title: 'Rain over the catchment', phase: 1, duration: 3.0, cue: 'store', camera: [-2, 30, 16], target: [-10, 6, -18] },
  { id: 'runoff', title: 'Runoff fills the upper reservoir', phase: 1, duration: 2.8, camera: [16, 21, 14], target: [-4, 3, -5] },
  { id: 'generate', title: 'Hydro and floating solar generate', phase: 2, duration: 3.2, cue: 'generate', camera: [20, 13, 24], target: [3, 2, 5] },
  { id: 'transmit', title: 'Substation steps up and distributes', phase: 3, duration: 2.8, cue: 'transmit', camera: [38, 21, 32], target: [18, 1, 12] },
  { id: 'supply', title: 'Water reaches towns, industry and farms', phase: 4, duration: 3.2, cue: 'supply', camera: [4, 27, 46], target: [6, 0, 18] },
  { id: 'return', title: 'Return pumping closes the loop', phase: 4, duration: 2.8, camera: [-26, 22, 26], target: [-4, 3, 4] },
  { id: 'overview', title: 'One closed water–energy loop', phase: 0, duration: 2.4, cue: 'ready', camera: [6, 54, 60], target: [2, 0, 0] },
];

export const STARTS = CHAPTERS.reduce<number[]>((a, c, i) => [...a, i === 0 ? 0 : a[i - 1] + CHAPTERS[i - 1].duration], []);
export const TOTAL = STARTS[STARTS.length - 1] + CHAPTERS[CHAPTERS.length - 1].duration;
/** Camera pose before the first chapter: high above the cloud deck. */
export const OPENING_CAMERA: { camera: [number, number, number]; target: [number, number, number] } = { camera: [2, 70, 26], target: [-6, 24, -14] };

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
export const smooth = (v: number) => { const x = clamp01(v); return x * x * (3 - 2 * x); };

/** Index of the chapter playing at time t (clamped to the last chapter). */
export function chapterAt(t: number): number {
  for (let i = CHAPTERS.length - 1; i >= 0; i--) if (t >= STARTS[i]) return i;
  return 0;
}

/** 0–1 progress through chapter `id` at time t (0 before it starts, 1 after it ends). */
export function progress(t: number, id: ChapterId): number {
  const i = CHAPTERS.findIndex(c => c.id === id);
  return clamp01((t - STARTS[i]) / CHAPTERS[i].duration);
}

/** Camera pose at time t: eased interpolation from the previous chapter's end pose to this chapter's end pose. */
export function cameraAt(t: number): { camera: [number, number, number]; target: [number, number, number] } {
  const i = chapterAt(t);
  const from = i === 0 ? OPENING_CAMERA : { camera: CHAPTERS[i - 1].camera, target: CHAPTERS[i - 1].target };
  const to = CHAPTERS[i];
  const k = smooth((t - STARTS[i]) / to.duration);
  const mix = (a: number[], b: number[]) => a.map((v, j) => v + (b[j] - v) * k) as [number, number, number];
  return { camera: mix(from.camera, to.camera), target: mix(from.target, to.target) };
}

/**
 * Story levels at time t (0–1 unless noted), shared by the 3D scene and the intro score so picture and sound move
 * together. `upper` / `lower` are drawn water heights in diorama units.
 */
export function levels(t: number) {
  const cl = progress(t, 'clouds'), rain = progress(t, 'rain'), runoff = progress(t, 'runoff'), gen = progress(t, 'generate');
  const tr = progress(t, 'transmit'), sup = progress(t, 'supply'), ret = progress(t, 'return'), ov = progress(t, 'overview');
  return {
    rain: smooth(rain * 3) * (1 - smooth((runoff - 0.4) * 2.5)),
    catchment: smooth(rain * 2) * (1 - smooth((gen - 0.2) * 3)),
    clouds: 1 - 0.55 * smooth(cl * 1.2 - 0.2) - 0.3 * smooth(gen * 2),
    day: smooth(gen * 1.5) * 0.85 + 0.15 * smooth(ov),
    flow: smooth(runoff * 1.5) * (1 - 0.5 * smooth(tr)),
    upper: 2.3 + 2.25 * smooth(runoff * 1.1),
    lower: -0.8 + 0.85 * smooth(gen * 1.4 - 0.25),
    turbine: smooth(gen * 3 - 0.6),
    sun: smooth(gen * 2 - 0.3),
    lights: smooth(tr * 1.6 - 0.3),
    green: smooth(sup * 1.2),
    returnFlow: smooth(ret * 1.6),
    overview: smooth(ov),
    /** Lightning: two heavy strikes inside the cloud deck, two more as the rain starts. */
    flash: (cl > 0 && cl < 1 ? Math.exp(-(((cl - 0.35) * 30) ** 2)) + 0.85 * Math.exp(-(((cl - 0.8) * 35) ** 2)) : 0)
      + (rain > 0 && rain < 1 ? Math.exp(-(((rain - 0.12) * 40) ** 2)) + 0.7 * Math.exp(-(((rain - 0.42) * 50) ** 2)) : 0),
    /** Storm intensity for the distant thunder bed: full in the clouds, gone once runoff reaches the project area. */
    storm: (1 - smooth(runoff * 2)) * (t > 0 ? 1 : 0),
  };
}

/** Playback speed of the intro from the page URL (?introSpeed=2), 0.5–3, default 1. Picture and score share the clock. */
export function introSpeed(): number {
  try {
    const v = Number(new URLSearchParams(window.location.search).get('introSpeed'));
    return Number.isFinite(v) && v >= 0.5 && v <= 3 ? v : 1;
  } catch { return 1; }
}
