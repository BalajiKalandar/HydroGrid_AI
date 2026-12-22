import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2, UserPlus, Users as UsersIcon } from 'lucide-react';
import { createApiUser, deleteApiUser, errorText, listApiUsers, setApiUserRole } from '../api.ts';
import { useSession } from './Auth.tsx';
import { istLabel } from '../lib/format.ts';
import { Button, Card, Empty, TABLE } from './ui.tsx';

/** Operator-only account management (shown only when signed in as an operator). */
export function Users() {
  const session = useSession();
  const client = useQueryClient();
  const users = useQuery({ queryKey: ['users'], queryFn: listApiUsers, enabled: session?.role === 'operator' });
  const create = useMutation({ mutationFn: createApiUser, onSuccess: () => client.invalidateQueries({ queryKey: ['users'] }) });
  const refresh = () => client.invalidateQueries({ queryKey: ['users'] });
  const fail = (err: unknown) => window.alert(errorText(err));
  const [form, setForm] = useState({ username: '', password: '', role: 'viewer' as 'viewer' | 'operator' });
  if (session?.role !== 'operator') return null;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await create.mutateAsync(form).then(() => setForm({ username: '', password: '', role: 'viewer' }), () => undefined);
  };
  const field = 'px-2 py-1.5 text-[13px]';
  return (
    <Card icon={UsersIcon} title="Users" subtitle="Viewers read every screen; operators can also run, publish, reset, upload and acknowledge">
      {!users.data?.length ? <Empty>No users.</Empty> : (
        <table className={TABLE} aria-label="Users">
          <thead><tr><th>User</th><th>Role</th><th>Created</th><th>Last sign-in</th><th /></tr></thead>
          <tbody className="text-ink">{users.data.map(u => (
            <tr key={u.username}><td>{u.username}{u.username === session.username ? <span className="text-xs text-ink-3"> (you)</span> : null}</td>
              <td>{u.username === session.username ? u.role : (
                <select className="px-1 py-0.5 text-xs" value={u.role} aria-label={`Role of ${u.username}`}
                  onChange={e => setApiUserRole(u.username, e.target.value as 'viewer' | 'operator').then(refresh, fail)}>
                  <option value="viewer">viewer</option><option value="operator">operator</option></select>)}</td><td className="text-xs text-ink-3">{istLabel(u.created_at)}</td>
              <td className="text-xs text-ink-3">{u.last_login_at ? istLabel(u.last_login_at) : 'never'}</td>
              <td>{u.username !== session.username && <button className="rounded p-0.5 text-ink-3 hover:text-red-300" aria-label={`Delete ${u.username}`} title="Delete user"
                onClick={() => { if (window.confirm(`Delete user ${u.username}? Their current sign-in stays valid until it expires (max 12 h).`)) deleteApiUser(u.username).then(refresh, fail); }}><Trash2 size={12} /></button>}</td></tr>))}</tbody>
        </table>)}
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={submit} aria-label="Create user">
        <label className="text-xs text-ink-2">Username<input className={`${field} mt-1 block`} pattern="[a-z0-9_.\-]{3,32}" title="3–32 lower-case letters, digits, _ . -"
          value={form.username} onChange={e => setForm({ ...form, username: e.target.value })} required /></label>
        <label className="text-xs text-ink-2">Password (12+)<input className={`${field} mt-1 block`} type="password" minLength={12} autoComplete="new-password"
          value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} required /></label>
        <label className="text-xs text-ink-2">Role<select className={`${field} mt-1 block`} value={form.role} onChange={e => setForm({ ...form, role: e.target.value as 'viewer' | 'operator' })}>
          <option value="viewer">viewer</option><option value="operator">operator</option></select></label>
        <Button disabled={create.isPending}><UserPlus size={14} /> Create user</Button>
      </form>
      {create.isError && <p className="mt-2 text-xs text-red-300">{errorText(create.error)}</p>}
    </Card>
  );
}
