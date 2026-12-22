import { useQuery } from '@tanstack/react-query';
import { Server } from 'lucide-react';
import { authConfig, listUploads, useReady } from '../api.ts';
import { Card, Status } from './ui.tsx';

/** One-glance platform status from /api/ready, /api/auth/config and /api/uploads (no secrets shown). */
export function SystemStatus() {
  const ready = useReady();
  const auth = useQuery({ queryKey: ['auth-config'], queryFn: authConfig, staleTime: 60_000 });
  const uploads = useQuery({ queryKey: ['uploads'], queryFn: listUploads });
  const r = ready.data as (typeof ready.data & { database?: boolean; schema_version?: number | null; registry_assets?: number;
    intelligence?: boolean; unpublished_runs?: number | null }) | undefined;
  const row = (label: string, ok: boolean | undefined, text: string) => (
    <li className="flex items-center justify-between gap-3 border-b border-line py-1.5 text-sm last:border-0">
      <span className="text-ink-2">{label}</span>
      <Status kind={ok === undefined ? 'info' : ok ? 'ok' : 'warn'}>{text}</Status>
    </li>
  );
  return (
    <Card icon={Server} title="System status" subtitle="Live from the API; refreshes every 15 s">
      <ul>
        {row('API', r?.ready, r ? (r.ready ? 'ready' : 'not ready') : 'checking…')}
        {row('Database', r?.database, r?.database ? `schema v${r.schema_version ?? '?'}` : 'unreachable')}
        {row('Asset registry', (r?.registry_assets ?? 0) > 0, `${r?.registry_assets ?? 0} assets`)}
        {row('Simulation engine', r?.intelligence, r?.intelligence ? 'reachable' : 'unreachable')}
        {row('Language model', r?.assistant ? r.assistant.llm_enabled : undefined,
          r?.assistant ? (r.assistant.llm_enabled ? `${r.assistant.provider} · ${r.assistant.model}` : 'off (deterministic answers)') : 'unknown')}
        {row('Sign-in', auth.data ? auth.data.required : undefined, auth.data ? (auth.data.required ? 'required (viewer / operator)' : 'off (open local API)') : 'unknown')}
        {row('Uploads', uploads.data?.enabled, uploads.data ? (uploads.data.enabled ? 'enabled' : 'disabled until sign-in is on') : 'unknown')}
        {row('MQTT events pending', r?.unpublished_runs == null ? undefined : r.unpublished_runs === 0,
          r?.unpublished_runs == null ? 'unknown' : r.unpublished_runs === 0 ? 'none' : `${r.unpublished_runs} run(s) awaiting retry`)}
      </ul>
    </Card>
  );
}
