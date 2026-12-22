import { useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, LogOut, Lock, Waves } from 'lucide-react';
import { authConfig, changePassword, errorText, signIn } from '../api.ts';
import { getSession, onSession, setSession } from '../lib/session.ts';
import { Button } from './ui.tsx';

export const useSession = () => useSyncExternalStore(onSession, getSession);

/** Shows the sign-in form when the API requires authentication and there is no valid session. */
export function AuthGate({ children }: { children: ReactNode }) {
  const config = useQuery({ queryKey: ['auth-config'], queryFn: authConfig, staleTime: 60_000, retry: 1 });
  const session = useSession();
  const client = useQueryClient();
  useEffect(() => { void client.invalidateQueries({ predicate: q => q.queryKey[0] !== 'auth-config' }); }, [session?.token, client]);
  if (config.data?.required && !session) return <SignIn />;
  return <>{children}</>;
}

function SignIn() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(undefined);
    try { setSession(await signIn(username, password)); } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };
  return (
    <div className="grid h-screen place-items-center bg-canvas">
      <form onSubmit={submit} className="w-[360px] rounded-lg border border-line-strong bg-panel-2 p-6 shadow-2xl shadow-black/50" aria-label="Sign in">
        <div className="mb-4 flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-md bg-gradient-to-br from-sky-500 to-cyan-600"><Waves size={18} className="text-white" /></div>
          <div><h1 className="text-base font-semibold text-ink">HydroGrid AI</h1><p className="text-xs text-ink-3">Sign in to the HydroGrid digital twin</p></div>
        </div>
        <label className="mb-3 block text-xs text-ink-2">Username
          <input className="mt-1 w-full px-2 py-1.5 text-sm" autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} required />
        </label>
        <label className="mb-3 block text-xs text-ink-2">Password
          <input className="mt-1 w-full px-2 py-1.5 text-sm" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required />
        </label>
        {error && <p className="mb-3 text-xs text-red-300" role="alert">{error}</p>}
        <Button disabled={busy || !username || !password}><Lock size={14} /> {busy ? 'Signing in…' : 'Sign in'}</Button>
        <p className="mt-4 text-[11px] text-ink-3">Viewers can read every screen; operators can also run simulations, publish, reset the demo and upload.</p>
      </form>
    </div>
  );
}

/** Header chip: signed-in user, role and sign-out (hidden when authentication is off). */
export function UserChip() {
  const session = useSession();
  if (!session) return null;
  return (
    <div className="flex items-center gap-2 border-l border-line pl-3 text-xs text-ink-2">
      <span><b className="text-ink">{session.username}</b> · {session.role}</span>
      <button className="rounded p-1 text-ink-3 hover:bg-panel-3 hover:text-ink" aria-label="Change password" title="Change password" onClick={async () => {
        const current = window.prompt('Current password');
        if (!current) return;
        const next = window.prompt('New password (12+ characters)');
        if (!next) return;
        try { await changePassword(current, next); window.alert('Password changed.'); } catch (err) { window.alert(errorText(err)); }
      }}><KeyRound size={14} /></button>
      <button className="rounded p-1 text-ink-3 hover:bg-panel-3 hover:text-ink" aria-label="Sign out" title="Sign out" onClick={() => setSession(null)}><LogOut size={14} /></button>
    </div>
  );
}
