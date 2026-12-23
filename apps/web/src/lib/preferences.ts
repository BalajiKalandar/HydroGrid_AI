import { create } from 'zustand';

/** User display preferences (U1). Stored in localStorage; nothing here is sent to the API. */
export type Theme = 'cinematic' | 'light' | 'contrast';
export type MotionPref = 'system' | 'reduced' | 'full';
/** Rendering quality presets (U10). `offline` also forbids external basemaps and CDN resources. */
export type Quality = 'ultra' | 'high' | 'balanced' | 'low' | 'offline';

export const THEMES: { id: Theme; label: string; hint: string }[] = [
  { id: 'cinematic', label: 'Cinematic dark', hint: 'Default deep-ocean theme' },
  { id: 'light', label: 'Professional light', hint: 'Bright offices and printouts' },
  { id: 'contrast', label: 'Control room', hint: 'High contrast, no translucency' },
];
export const QUALITIES: { id: Quality; label: string; hint: string }[] = [
  { id: 'ultra', label: 'Ultra', hint: 'Full pixel ratio, bloom, shadows, dense particles' },
  { id: 'high', label: 'High', hint: 'Recommended for presentations' },
  { id: 'balanced', label: 'Balanced', hint: 'Normal laptop use' },
  { id: 'low', label: 'Low', hint: 'No post-processing, reduced pixel ratio and particles' },
  { id: 'offline', label: 'Offline', hint: 'Local resources only: no external basemaps or tiles' },
];

interface Prefs {
  theme: Theme;
  motion: MotionPref;
  quality: Quality;
  /** The cinematic introduction has been seen (it is then skipped on load; replay from the menu). */
  introSeen: boolean;
  /** Play the intro on every page load. The first visit always plays it (introSeen false); afterwards the user decides. */
  introEveryLoad: boolean;
  /** Selected GIS basemap id (lib/basemaps.ts). */
  basemap: string;
  /** Explicit consent to request external basemap tiles (tile requests reveal the viewed area to the provider). */
  externalMaps: boolean;
  set: (patch: Partial<Omit<Prefs, 'set'>>) => void;
}

const KEY = 'hydrogrid.prefs';
const DEFAULTS = { theme: 'cinematic' as Theme, motion: 'system' as MotionPref, quality: 'high' as Quality, introSeen: false, introEveryLoad: false, basemap: 'engineering', externalMaps: false };

function load(): typeof DEFAULTS {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<typeof DEFAULTS>) }; } catch { return DEFAULTS; }
}

export const usePrefs = create<Prefs>(set => ({
  ...load(),
  set: patch => set(s => {
    const next = { ...s, ...patch };
    const { set: _omit, ...persist } = next;
    localStorage.setItem(KEY, JSON.stringify(persist));
    return patch;
  }),
}));

/** True when decorative motion must stop: the user setting, or the OS preference when the setting is "system". */
export function reducedMotion(pref: MotionPref = usePrefs.getState().motion) {
  if (pref === 'reduced') return true;
  if (pref === 'full') return false;
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
export function useReducedMotionPref() { return reducedMotion(usePrefs(s => s.motion)); }

/** Mirror theme and motion onto <html> so CSS tokens and the reduce-motion rule apply everywhere. */
export function applyPrefs() {
  const root = document.documentElement;
  const sync = (s: Prefs, prev?: Prefs) => {
    if (prev && prev.theme !== s.theme && !reducedMotion(s.motion)) {
      root.classList.add('theme-switching');
      setTimeout(() => root.classList.remove('theme-switching'), 400);
    }
    if (s.theme === 'cinematic') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', s.theme);
    root.classList.toggle('reduce-motion', s.motion === 'reduced');
    root.dataset.quality = s.quality;
  };
  sync(usePrefs.getState());
  return usePrefs.subscribe((s, prev) => sync(s, prev));
}

/** Read a CSS colour token (charts and WebGL scenes need literal colours). */
export function token(name: string, fallback = '#888') {
  if (typeof document === 'undefined') return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Pixel-ratio and effect budget per quality preset, used by the Three.js scenes. */
let software: boolean | undefined;
/** True when WebGL runs on a CPU rasteriser (SwiftShader, llvmpipe): heavy effects can freeze the page there. */
export function softwareRenderer(): boolean {
  if (software !== undefined) return software;
  software = false;
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const name = gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    software = /swiftshader|llvmpipe|softpipe|software/i.test(name);
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* keep false */ }
  return software;
}

export function renderBudget(q: Quality) {
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  // A software rasteriser gets the low budget unless the user explicitly picked Ultra
  if (q !== 'ultra' && typeof document !== 'undefined' && softwareRenderer()) q = 'low';
  switch (q) {
    case 'ultra': return { dpr: Math.min(dpr, 2), bloom: true, shadows: true, particles: 1, antialias: true, env: true };
    case 'high': return { dpr: Math.min(dpr, 1.5), bloom: true, shadows: true, particles: 0.7, antialias: true, env: true };
    case 'balanced': return { dpr: Math.min(dpr, 1.25), bloom: true, shadows: false, particles: 0.45, antialias: true, env: true };
    case 'low': return { dpr: 1, bloom: false, shadows: false, particles: 0.2, antialias: false, env: false };
    case 'offline': return { dpr: Math.min(dpr, 1.25), bloom: true, shadows: false, particles: 0.45, antialias: true, env: true };
  }
}
