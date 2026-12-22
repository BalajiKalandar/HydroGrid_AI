/** Browser session for API authentication: token kept in sessionStorage (cleared when the tab closes). */
export type Session = { username: string; role: 'viewer' | 'operator'; token: string; expires_at_utc: string };
const KEY = 'hydrogrid.session';
const listeners = new Set<() => void>();

export function getSession(): Session | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Session | null;
    return s && Date.parse(s.expires_at_utc) > Date.now() ? s : null;
  } catch { return null; }
}
export function setSession(s: Session | null) {
  if (s) sessionStorage.setItem(KEY, JSON.stringify(s)); else sessionStorage.removeItem(KEY);
  listeners.forEach(l => l());
}
export function onSession(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
