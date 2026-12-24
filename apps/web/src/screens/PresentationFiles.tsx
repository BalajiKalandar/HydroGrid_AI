import { Suspense, lazy, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, ExternalLink, Maximize2, Minus, Plus, X, FileText, FileVideo, Film, FolderOpen, Globe2, Image as ImageIcon, RefreshCw, type LucideIcon } from 'lucide-react';
import { presentationUrl, usePresentationFiles, type PresentationFile } from '../api.ts';
import { Badge, Button, Card, Empty, PageHeader, Segmented, Skeleton } from '../components/ui.tsx';

const LiveWall = lazy(() => import('./LiveWall.tsx').then(m => ({ default: m.LiveWall })));
type View = 'files' | 'wall';
const VIEW_KEY = 'hydrogrid.presentationView';

/**
 * Presentation Files (Project Studio): poster, SRS, recorded demo and any other presentation material.
 * Read-only: files come from the local presentation folder (`demo_output/`, git-ignored) through /api/presentation.
 */
const KIND: Record<PresentationFile['kind'], { label: string; icon: LucideIcon }> = {
  image: { label: 'Image', icon: ImageIcon },
  video: { label: 'Video', icon: FileVideo },
  pdf: { label: 'PDF', icon: FileText },
  page: { label: 'Web page', icon: Globe2 },
  document: { label: 'Document', icon: FileText },
};
const ORDER: PresentationFile['kind'][] = ['video', 'image', 'pdf', 'page', 'document'];

const size = (b: number) => b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`;
const title = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
const LINK = 'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors';

function Preview({ f }: { f: PresentationFile }) {
  const Icon = KIND[f.kind].icon;
  if (f.kind === 'image') return <img src={presentationUrl(f.name)} alt={title(f.name)} loading="lazy" className="h-full w-full object-cover object-top" />;
  if (f.kind === 'video') return <video src={presentationUrl(f.name)} controls preload="metadata" className="h-full w-full bg-black object-contain" aria-label={title(f.name)} />;
  return <div className="grid h-full w-full place-items-center bg-panel-2/70"><Icon size={40} className="text-ink-3" aria-hidden /></div>;
}

function FileCard({ f, onView }: { f: PresentationFile; onView: (f: PresentationFile) => void }) {
  const wide = f.kind === 'video';
  return (
    <section className={`glass flex flex-col overflow-hidden rounded-xl border border-line ${wide ? 'md:col-span-2' : ''}`} data-presentation-file={f.name}>
      {f.kind === 'image'
        ? <button onClick={() => onView(f)} className="h-56 cursor-zoom-in" aria-label={`View ${f.name}`}><Preview f={f} /></button>
        : <div className={wide ? 'aspect-video' : 'h-56'}><Preview f={f} /></div>}
      <div className="flex flex-1 flex-col gap-2 border-t border-line/80 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-[14px] font-semibold capitalize text-ink" title={f.name}>{title(f.name)}</h3>
            <p className="truncate text-xs text-ink-3">{f.name} · {size(f.size_bytes)} · {new Date(f.modified_utc).toLocaleString()}</p>
          </div>
          <Badge>{KIND[f.kind].label}</Badge>
        </div>
        <div className="mt-auto flex gap-2">
          {f.kind === 'image'
            ? <button onClick={() => onView(f)} className={`${LINK} border border-line-strong text-ink-2 hover:border-accent hover:text-ink`}><Maximize2 size={14} aria-hidden />View</button>
            : <a href={presentationUrl(f.name)} target="_blank" rel="noopener" className={`${LINK} border border-line-strong text-ink-2 hover:border-accent hover:text-ink`}>
                <ExternalLink size={14} aria-hidden />View
              </a>}
          <a href={presentationUrl(f.name, true)} download={f.name} className={`${LINK} bg-gradient-to-b from-accent to-accent-strong text-white hover:brightness-110`}>
            <Download size={14} aria-hidden />Download
          </a>
        </div>
      </div>
    </section>
  );
}

/** Full-window image viewer: opens at the window width (tall posters scroll), with zoom steps and fit-to-screen. */
const ZOOMS = [0.5, 0.75, 1, 1.5, 2, 3];
function ImageViewer({ f, onClose }: { f: PresentationFile; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);            // 1 = window width
  const [fit, setFit] = useState(false);          // whole image on screen
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const step = (d: number) => { setFit(false); setZoom(z => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(z) + d))] ?? 1); };
  const tool = 'grid h-8 w-8 place-items-center rounded-md text-ink-2 hover:bg-panel-3 hover:text-ink';
  return (
    <div className="fixed inset-0 z-[200] flex flex-col bg-black/90 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={title(f.name)} data-presentation-viewer>
      <div className="flex items-center gap-2 border-b border-line bg-panel/95 px-4 py-2">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold capitalize text-ink">{title(f.name)}</span>
        <button className={tool} onClick={() => step(-1)} aria-label="Zoom out" title="Zoom out"><Minus size={16} /></button>
        <span className="w-14 text-center text-xs tabular-nums text-ink-3">{fit ? 'Fit' : `${Math.round(zoom * 100)} %`}</span>
        <button className={tool} onClick={() => step(1)} aria-label="Zoom in" title="Zoom in"><Plus size={16} /></button>
        <button className={`${LINK} border border-line-strong text-ink-2 hover:text-ink`} onClick={() => { setFit(v => !v); setZoom(1); }}>{fit ? 'Fit width' : 'Fit screen'}</button>
        <a href={presentationUrl(f.name, true)} download={f.name} className={`${LINK} bg-gradient-to-b from-accent to-accent-strong text-white hover:brightness-110`}><Download size={14} aria-hidden />Download</a>
        <button className={tool} onClick={onClose} aria-label="Close viewer" title="Close (Esc)"><X size={18} /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
        <img src={presentationUrl(f.name)} alt={title(f.name)} className="mx-auto block max-w-none"
          style={fit ? { maxHeight: '100%', maxWidth: '100%', width: 'auto', height: 'auto' } : { width: `${zoom * 100}%` }} />
      </div>
    </div>
  );
}

export function PresentationFiles() {
  const q = usePresentationFiles();
  const [viewing, setViewing] = useState<PresentationFile>();
  const [view, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === 'wall' ? 'wall' : 'files'));
  const choose = (v: View) => { setView(v); localStorage.setItem(VIEW_KEY, v); };
  const files = [...(q.data?.files ?? [])].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.name.localeCompare(b.name));
  return (
    <div className="space-y-4">
      <PageHeader title={view === 'wall' ? 'Live wall' : 'Presentation Files'} eyebrow="Project Studio · Presentation">
        <div className="w-64"><Segmented label="Presentation view" value={view} onChange={choose}
          options={[{ id: 'files', label: 'Files', hint: 'Poster, SRS, recorded demo' }, { id: 'wall', label: 'Live wall', hint: 'Four live 3D views on one screen' }]} /></div>
        {view === 'files' && <Button variant="outline" onClick={() => void q.refetch()} disabled={q.isFetching}><RefreshCw size={14} className={q.isFetching ? 'animate-spin' : ''} aria-hidden />Refresh</Button>}
      </PageHeader>
      {view === 'wall' && <Suspense fallback={<Skeleton className="h-[70vh]" />}><LiveWall /></Suspense>}
      {view === 'files' && <Card icon={FolderOpen} title="Poster, SRS, recorded demo and other presentation material"
        subtitle="View in the browser or download. To add a file, copy it into the project's demo_output folder and press Refresh: PNG, JPG, WebP, WebM, MP4, PDF, HTML, Markdown, text, Word, PowerPoint or Excel.">
        {q.isLoading && <Skeleton className="h-56" />}
        {q.isError && <Empty icon={Film}>The presentation list could not be loaded. Check that the API is running.</Empty>}
        {q.data && !q.data.enabled && <Empty icon={FolderOpen}>No presentation folder is mounted on the API (PRESENTATION_DIR).</Empty>}
        {q.data?.enabled && !files.length && <Empty icon={FolderOpen}>No presentation files yet. Copy files into demo_output and press Refresh.</Empty>}
        {files.length > 0 && <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{files.map(f => <FileCard key={f.name} f={f} onView={setViewing} />)}</div>}
      </Card>}
      {viewing && createPortal(<ImageViewer f={viewing} onClose={() => setViewing(undefined)} />, document.body)}
    </div>
  );
}
