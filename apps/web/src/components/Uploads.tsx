import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import { errorText, imageUrl, listUploads, uploadFile } from '../api.ts';
import { useSession } from './Auth.tsx';
import { istLabel } from '../lib/format.ts';
import { Badge, Button, Card, Empty, TABLE } from './ui.tsx';

const size = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} kB`);

/** Operator uploads (CSV, JSON, GeoJSON, PDF, PNG, JPEG): stored privately, labelled unverified, never used by the engine. */
export function Uploads() {
  const list = useQuery({ queryKey: ['uploads'], queryFn: listUploads });
  const session = useSession();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string>();
  const upload = useMutation({ mutationFn: uploadFile, onSuccess: () => client.invalidateQueries({ queryKey: ['uploads'] }) });
  const enabled = list.data?.enabled && session?.role === 'operator';
  return (
    <Card icon={Upload} title="Uploaded files" subtitle="User-supplied, unverified; stored privately and not used by the simulation">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input ref={input} type="file" className="hidden" accept=".csv,.json,.geojson,.pdf,.png,.jpg,.jpeg" onChange={async e => {
          const file = e.target.files?.[0]; e.target.value = '';
          if (!file) return;
          setError(undefined);
          try { await upload.mutateAsync(file); } catch (err) { setError(errorText(err)); }
        }} />
        <Button disabled={!enabled || upload.isPending} onClick={() => input.current?.click()}><Upload size={14} /> {upload.isPending ? 'Uploading…' : 'Upload file'}</Button>
        <Badge tone="amber">uploaded · unverified</Badge>
        <span className="text-xs text-ink-3">{!list.data?.enabled ? 'Uploads need authentication on (AUTH_REQUIRED=true) and object storage.'
          : session?.role !== 'operator' ? 'Operator role required to upload.' : `CSV, JSON, GeoJSON, PDF, PNG or JPEG up to ${size(list.data.max_bytes)}; type and content are checked.`}</span>
      </div>
      {error && <p className="mb-2 text-xs text-red-300" role="alert">{error}</p>}
      {!list.data?.uploads.length ? <Empty>No files uploaded.</Empty> : (
        <table className={TABLE} aria-label="Uploaded files">
          <thead><tr><th>File</th><th>Type</th><th>Size</th><th>Content</th><th>By</th><th>When</th><th /></tr></thead>
          <tbody className="text-ink">{list.data.uploads.map(u => (
            <tr key={u.upload_id}>
              <td className="max-w-[16rem] truncate" title={`sha256 ${u.sha256}`}>{u.filename}</td>
              <td className="uppercase text-ink-2">{u.kind}</td>
              <td className="tabular-nums">{size(u.size_bytes)}</td>
              <td className="text-xs text-ink-3">{Object.entries(u.summary).filter(([, v]) => v !== undefined && !Array.isArray(v)).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(' · ') || '—'}</td>
              <td className="text-ink-2">{u.uploaded_by}</td>
              <td className="text-xs text-ink-3">{istLabel(u.created_at)}</td>
              <td><a className="inline-flex items-center gap-1 text-xs text-accent hover:underline" href={imageUrl(`/api/uploads/${u.upload_id}/content`)}><Download size={12} /> download</a></td>
            </tr>))}</tbody>
        </table>)}
    </Card>
  );
}
