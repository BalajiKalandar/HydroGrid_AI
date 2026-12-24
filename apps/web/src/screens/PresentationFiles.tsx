import { Download, ExternalLink, FileText, FileVideo, Film, FolderOpen, Globe2, Image as ImageIcon, RefreshCw, type LucideIcon } from 'lucide-react';
import { presentationUrl, usePresentationFiles, type PresentationFile } from '../api.ts';
import { Badge, Button, Card, Empty, PageHeader, Skeleton } from '../components/ui.tsx';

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

function FileCard({ f }: { f: PresentationFile }) {
  const wide = f.kind === 'video';
  return (
    <section className={`glass flex flex-col overflow-hidden rounded-xl border border-line ${wide ? 'md:col-span-2' : ''}`} data-presentation-file={f.name}>
      <div className={wide ? 'aspect-video' : 'h-56'}><Preview f={f} /></div>
      <div className="flex flex-1 flex-col gap-2 border-t border-line/80 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-[14px] font-semibold capitalize text-ink" title={f.name}>{title(f.name)}</h3>
            <p className="truncate text-xs text-ink-3">{f.name} · {size(f.size_bytes)} · {new Date(f.modified_utc).toLocaleString()}</p>
          </div>
          <Badge>{KIND[f.kind].label}</Badge>
        </div>
        <div className="mt-auto flex gap-2">
          <a href={presentationUrl(f.name)} target="_blank" rel="noopener" className={`${LINK} border border-line-strong text-ink-2 hover:border-accent hover:text-ink`}>
            <ExternalLink size={14} aria-hidden />View
          </a>
          <a href={presentationUrl(f.name, true)} download={f.name} className={`${LINK} bg-gradient-to-b from-accent to-accent-strong text-white hover:brightness-110`}>
            <Download size={14} aria-hidden />Download
          </a>
        </div>
      </div>
    </section>
  );
}

export function PresentationFiles() {
  const q = usePresentationFiles();
  const files = [...(q.data?.files ?? [])].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.name.localeCompare(b.name));
  return (
    <div className="space-y-4">
      <PageHeader title="Presentation Files" eyebrow="Project Studio">
        <Button variant="outline" onClick={() => void q.refetch()} disabled={q.isFetching}><RefreshCw size={14} className={q.isFetching ? 'animate-spin' : ''} aria-hidden />Refresh</Button>
      </PageHeader>
      <Card icon={FolderOpen} title="Poster, SRS, recorded demo and other presentation material"
        subtitle="View in the browser or download. To add a file, copy it into the project's demo_output folder and press Refresh: PNG, JPG, WebP, WebM, MP4, PDF, HTML, Markdown, text, Word, PowerPoint or Excel.">
        {q.isLoading && <Skeleton className="h-56" />}
        {q.isError && <Empty icon={Film}>The presentation list could not be loaded. Check that the API is running.</Empty>}
        {q.data && !q.data.enabled && <Empty icon={FolderOpen}>No presentation folder is mounted on the API (PRESENTATION_DIR).</Empty>}
        {q.data?.enabled && !files.length && <Empty icon={FolderOpen}>No presentation files yet. Copy files into demo_output and press Refresh.</Empty>}
        {files.length > 0 && <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{files.map(f => <FileCard key={f.name} f={f} />)}</div>}
      </Card>
    </div>
  );
}
