import { RefreshCw } from 'lucide-react';
import { errorText, useCreateRun } from '../api.ts';
import { useApp } from '../store.ts';
import type { RunDetail } from '../lib/types.ts';
import { rerunRequest, type VerificationFlag } from '../lib/rerun.ts';
import { Button } from './ui.tsx';

/** Re-runs the selected run with a verification switched on (a new simulation run; never actuation) and selects it. */
export function RerunButton({ run, flag, label }: { run: RunDetail; flag: VerificationFlag; label: string }) {
  const create = useCreateRun();
  const setRun = useApp(s => s.setRun);
  return (
    <div className="flex flex-col items-end gap-1">
      <Button onClick={async () => setRun((await create.mutateAsync(rerunRequest(run, flag))).run.simulation_run_id)} disabled={create.isPending}>
        <RefreshCw size={14} className={create.isPending ? 'animate-spin' : ''} />{create.isPending ? 'Simulating…' : label}
      </Button>
      {create.isError && <p className="text-xs text-red-300">{errorText(create.error)}</p>}
    </div>
  );
}
