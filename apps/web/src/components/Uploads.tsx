import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, LineChart, Search, Trash2, Upload } from 'lucide-react';
import { deleteUpload, errorText, imageUrl, listUploads, searchUploads, uploadFile, uploadSeries } from '../api.ts';
import { TimeChart } from './Chart.tsx';
import { useSession } from './Auth.tsx';
import { istLabel } from '../lib/format.ts';
import { Badge, Button, Card, Empty, TABLE } from './ui.tsx';

/** Chart of one numeric column of an uploaded CSV; labelled as uploaded, unverified data (not simulated, not measured by HG-001). */
function UploadPlot({ id }: { id: string }) {
  const series = useQuery({ queryKey: ['upload-series', id], queryFn: () => uploadSeries(id) });
  const [column, setColumn] = useState<string>();
  if (series.isError) return <p className="mt-3 text-xs text-red-300">{errorText(series.error)}</p>;
  if (!series.data) return <Empty>Loading CSV…</Empty>;
  const names = Object.keys(series.data.columns);
  if (!names.length) return <Empty>No numeric columns found in {series.data.filename}.</Empty>;
  const chosen = column && names.includes(column) ? column : names[0];
  return (
    <div className="mt-4 border-t border-line pt-3">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-2">
        <span className="font-semibold text-ink">{series.data.filename}</span>
        <select className="px-2 py-1 text-[13px]" value={chosen} onChange={e => setColumn(e.target.value)} aria-label="Column to plot">
          {names.map(n => <option key={n} value={n}>{n}</option>)}
        </select>
        <Badge tone="amber">uploaded · unverified</Badge>
        <span className="text-ink-3">x: {series.data.label_column || 'row'}{series.data.truncated ? ' · first 5000 rows' : ''}{series.data.skipped.length ? ` · non-numeric skipped: ${series.data.skipped.join(', ')}` : ''}</span>
      </div>
      <TimeChart labels={series.data.labels} yName={chosen} height={220}
        series={[{ name: `${chosen} (uploaded)`, data: series.data.columns[chosen].map(v => v ?? Number.NaN), color: '#e0a050' }]} />
    </div>
  );
}

/** Search inside uploaded CSV/JSON/GeoJSON/PDF files; results are shown as unverified quotes, never as approved knowledge. */
function UploadSearch() {
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const hits = useQuery({ queryKey: ['upload-search', term], queryFn: () => searchUploads(term), enabled: term.length >= 2 });
  return (
    <div className="mt-4 border-t border-line pt-3">
      <form className="mb-2 flex gap-2" onSubmit={e => { e.preventDefault(); setTerm(q.trim()); }}>
        <input className="flex-1 px-2 py-1.5 text-[13px]" placeholder="Search uploaded files…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search uploaded files" />
        <Button disabled={q.trim().length < 2}><Search size={14} /> Search</Button>
      </form>
      {hits.data && <p className="mb-2 text-xs text-warn">{hits.data.note}</p>}
      {hits.data && !hits.data.results.length && <Empty>No matching uploaded content.</Empty>}
      <ul className="space-y-2">{hits.data?.results.map(h => (
        <li key={`${h.upload_id}-${h.ordinal}`} className="rounded bg-panel p-2">
          <div className="mb-1 text-xs text-ink-3">{h.filename} · part {h.ordinal + 1} · <Badge tone="amber">unverified</Badge></div>
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap text-xs text-ink-2">{h.body.slice(0, 1200)}</pre>
        </li>))}</ul>
    </div>
  );
}

const size = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} kB`);

/** Operator uploads (CSV, JSON, GeoJSON, PDF, PNG, JPEG): stored privately, labelled unverified, never used by the engine. */
export function Uploads() {
  const list = useQuery({ queryKey: ['uploads'], queryFn: listUploads });
  const session = useSession();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string>();
  const upload = useMutation({ mutationFn: uploadFile, onSuccess: () => client.invalidateQueries({ queryKey: ['uploads'] }) });
  const [plotId, setPlotId] = useState<string>();
  const remove = useMutation({ mutationFn: deleteUpload, onSuccess: () => client.invalidateQueries({ queryKey: ['uploads'] }) });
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
          <thead><tr><th>File</th><th>Type</th><th>Size</th><th>Content</th><th>Searchable</th><th>By</th><th>When</th><th /></tr></thead>
          <tbody className="text-ink">{list.data.uploads.map(u => (
            <tr key={u.upload_id}>
              <td className="max-w-[16rem] truncate" title={`sha256 ${u.sha256}`}>{u.filename}</td>
              <td className="uppercase text-ink-2">{u.kind}</td>
              <td className="tabular-nums">{size(u.size_bytes)}</td>
              <td className="text-xs text-ink-3">{Object.entries(u.summary).filter(([, v]) => v !== undefined && !Array.isArray(v)).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(' · ') || '—'}</td>
              <td className="tabular-nums text-ink-2">{u.indexed_chunks ? `${u.indexed_chunks} chunks` : '—'}</td>
              <td className="text-ink-2">{u.uploaded_by}</td>
              <td className="text-xs text-ink-3">{istLabel(u.created_at)}</td>
              <td><a className="inline-flex items-center gap-1 text-xs text-accent hover:underline" href={imageUrl(`/api/uploads/${u.upload_id}/content`)}><Download size={12} /> download</a>
                {u.kind === 'csv' && <button className="ml-2 inline-flex items-center gap-1 text-xs text-accent hover:underline" onClick={() => setPlotId(plotId === u.upload_id ? undefined : u.upload_id)}><LineChart size={12} /> plot</button>}
                {session?.role === 'operator' && <button className="ml-2 rounded p-0.5 text-ink-3 hover:text-red-300" aria-label={`Delete ${u.filename}`} title="Delete"
                  onClick={() => { if (window.confirm(`Delete ${u.filename}? This removes the file and its search index.`)) remove.mutate(u.upload_id); }}><Trash2 size={12} /></button>}</td>
            </tr>))}</tbody>
        </table>)}
      {plotId && <UploadPlot id={plotId} />}
      {!!list.data?.uploads.some(u => u.indexed_chunks) && <UploadSearch />}
    </Card>
  );
}
