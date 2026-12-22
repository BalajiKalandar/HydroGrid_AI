import { errorText, imageUrl, useInspection, useSyncInspection } from '../api.ts';
import { istLabel } from '../lib/format.ts';
import type { PhaseId } from '../lib/reasons.ts';
import { Badge, Card, Empty } from './ui.tsx';

const SIZE = 240;

/** Procedural synthetic inspection images with rule-based analyzer output and (labelled) ground truth. */
export function InspectionPanel({ phase }: { phase: PhaseId }) {
  const images = useInspection(phase);
  const sync = useSyncInspection();
  if (images.isLoading) return <Empty>Loading inspection images…</Empty>;
  if (!images.data?.length) {
    return (
      <Empty>
        No inspection images loaded.{' '}
        <button className="ml-2 rounded-md bg-blue-600 px-3 py-1 text-sm text-white disabled:opacity-50" disabled={sync.isPending} onClick={() => sync.mutate()}>
          {sync.isPending ? 'Loading…' : 'Load synthetic inspection set'}
        </button>
        {sync.isError && <div className="mt-2 text-red-700">{errorText(sync.error)}</div>}
      </Empty>
    );
  }
  return (
    <div className="space-y-3">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {images.data.map(img => {
          const agree = img.analysis.predicted_class === img.annotation.defect_class;
          const scale = SIZE / img.width_px;
          const box = img.annotation.box;
          return (
            <Card key={img.image_id} title={<span className="font-mono text-xs">{img.asset_code}</span>} actions={<Badge>{img.image_type}</Badge>}>
              <div className="relative mx-auto" style={{ width: SIZE, height: SIZE }}>
                <img src={imageUrl(img.content_url)} width={SIZE} height={SIZE} alt={`${img.image_type} inspection of ${img.asset_code}`} className="rounded" />
                {box && <div className="absolute border-2 border-red-500" style={{ left: box[0] * scale, top: box[1] * scale, width: box[2] * scale, height: box[3] * scale }} />}
              </div>
              <div className="mt-2 space-y-1 text-sm">
                <div>Analyzer: <Badge tone={img.analysis.predicted_class === 'healthy' ? 'green' : 'red'}>{img.analysis.predicted_class}</Badge></div>
                <div className="text-xs text-slate-600">Ground truth (procedural label): {img.annotation.defect_class}{img.annotation.severity_class ? ` · ${img.annotation.severity_class}` : ''} · {img.annotation.component_name}</div>
                <div>{agree ? <Badge tone="green">matches label</Badge> : <Badge tone="red">disagrees with label</Badge>}</div>
                <div className="text-xs text-slate-500">{istLabel(img.timestamp_utc)}</div>
              </div>
            </Card>
          );
        })}
      </div>
      <p className="text-xs text-slate-500">
        Synthetic images generated procedurally (red box = ground-truth defect region). The analyzer uses simple image statistics
        ({images.data[0].analysis.method}); thresholds were set on these same images, so agreement is a consistency check, not an accuracy claim.
        No structural, thermal or safety diagnosis is made; a qualified inspector must review any finding.
      </p>
    </div>
  );
}
