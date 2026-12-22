import { useEffect, useState } from 'react';
import { Boxes } from 'lucide-react';
import { useAssets } from '../../api.ts';
import { useApp } from '../../store.ts';
import { TWIN_TITLE, twinKindFor, type TwinKind } from '../../lib/twins.ts';
import type { Step } from '../../lib/types.ts';
import { Card } from '../ui.tsx';
import { Twin } from './Twin.tsx';

/** Equipment twin card for a phase screen; follows the shared selection when it belongs to one of its views. */
export function TwinCard({ kinds, step, subtitle }: { kinds: TwinKind[]; step: Step; subtitle?: string }) {
  const assetId = useApp(s => s.assetId);
  const assets = useAssets();
  const selectedKind = twinKindFor(assets.data?.features.find(f => f.id === assetId)?.properties.asset_code);
  const [kind, setKind] = useState<TwinKind>(kinds[0]);
  useEffect(() => { if (selectedKind && kinds.includes(selectedKind)) setKind(selectedKind); }, [selectedKind, kinds]);
  return (
    <Card icon={Boxes} title="Engineering digital twin" subtitle={subtitle ?? TWIN_TITLE[kind]}
      actions={kinds.length > 1 ? (
        <div className="flex gap-1 rounded-md bg-panel-3 p-0.5" role="group" aria-label="Twin view">
          {kinds.map(k => (
            <button key={k} onClick={() => setKind(k)} aria-pressed={kind === k}
              className={`rounded px-2 py-0.5 text-xs ${kind === k ? 'bg-panel text-ink' : 'text-ink-3 hover:text-ink'}`}>{TWIN_TITLE[k].split(' and ')[0]}</button>
          ))}
        </div>
      ) : undefined}>
      <Twin kind={kind} step={step} />
    </Card>
  );
}
