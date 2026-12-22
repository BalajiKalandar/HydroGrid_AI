import { useQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';
import { auditEvents } from '../api.ts';
import { useSession } from './Auth.tsx';
import { istLabel } from '../lib/format.ts';
import { Card, Empty, TABLE } from './ui.tsx';

/** Recent state-changing API requests (who, what, when, outcome). Operators only when authentication is on. */
export function AuditLog() {
  const session = useSession();
  const visible = !session || session.role === 'operator';
  const events = useQuery({ queryKey: ['audit'], queryFn: () => auditEvents(50), enabled: visible, refetchInterval: 30_000 });
  if (!visible) return null;
  return (
    <Card icon={ScrollText} title="Audit log" subtitle="Last 50 changes made through the API; no request bodies or passwords are stored">
      {!events.data?.length ? <Empty>{events.isError ? 'Audit log unavailable.' : 'No changes recorded yet.'}</Empty> : (
        <div className="max-h-72 overflow-y-auto">
          <table className={TABLE} aria-label="Audit log">
            <thead><tr><th>When</th><th>User</th><th>Action</th><th>Result</th><th>Time</th></tr></thead>
            <tbody className="text-ink">{events.data.map(e => (
              <tr key={e.audit_id}>
                <td className="text-xs text-ink-3">{istLabel(e.occurred_at)}</td>
                <td>{e.username ?? <span className="text-ink-3">anonymous</span>}{e.role ? <span className="text-xs text-ink-3"> · {e.role}</span> : null}</td>
                <td className="font-mono text-xs">{e.method} {e.path}</td>
                <td className={e.status < 400 ? 'text-ok' : 'text-red-300'}>{e.status}</td>
                <td className="tabular-nums text-xs text-ink-3">{e.duration_ms} ms</td>
              </tr>))}</tbody>
          </table>
        </div>)}
    </Card>
  );
}
