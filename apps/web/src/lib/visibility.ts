import { usePrefs } from './preferences.ts';
import { useEffect, useState, type RefObject } from 'react';

/**
 * True while the element is at least partly in the viewport and the browser tab is visible. WebGL views (Cesium map,
 * equipment twins) use it to stop their render loops when nobody can see them; nothing else depends on it.
 */
export function useOnScreen(ref: RefObject<Element | null>, margin = '100px'): boolean {
  const [inView, setInView] = useState(true);
  const [tabVisible, setTabVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { rootMargin: margin });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, margin]);
  useEffect(() => {
    const onChange = () => setTabVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return inView && tabVisible;
}

/** The user's operating-system "reduce motion" preference; continuous flow / rotation animation is skipped when set. */
export function useReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const mq = matchMedia(query);
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  // The Settings motion preference overrides the OS setting in either direction.
  const pref = usePrefs(p => p.motion);
  return pref === 'reduced' ? true : pref === 'full' ? false : reduced;
}
