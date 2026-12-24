import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, CheckCircle2, Copy, Download, FileUp, FolderKanban, ListChecks, Lock, Play, RotateCcw, Settings2, ShieldCheck, Trash2, X } from 'lucide-react';
import {
  datasetPreview, errorText, openVersionReport, packageUrl, projectApi, submitJob, uploadProjectFile, useCatalogue, useJob, useJobs, useProject, useProjects, useScenarios,
  useScope, useVersion, type Finding, type ProjectListItem, type Job, type LayerCounts, type ProjectDetail, type RequiredAssumption,
} from '../api.ts';
import { BUILTIN_PROJECT, BUILTIN_VERSION, useApp } from '../store.ts';
import { Badge, Button, Card, Drawer, Empty, KeyValues, PageHeader, Segmented, TABLE, type BadgeTone } from '../components/ui.tsx';
import { LifecycleRing, ProjectThumb, StudioStepper, stagesFor } from '../components/StudioViz.tsx';
import { emitAudio } from '../lib/audioEvents.ts';

const LAYERS: [string, string][] = [['L1', 'File'], ['L2', 'Schema'], ['L3', 'Quality'], ['L4', 'Spatial'], ['L5', 'Engineering'], ['L6', 'Readiness']];
const STATUS_TONE: Record<string, BadgeTone> = { twin_ready: 'green', validated: 'cyan', review_required: 'amber', uploaded: 'blue', draft: 'slate', archived: 'slate' };
const JOB_TONE: Record<Job['status'], BadgeTone> = { queued: 'slate', running: 'blue', completed: 'green', failed: 'red', cancelled: 'amber' };
const input = 'w-full rounded-md border border-line bg-panel-2 px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none';
const fmtBytes = (n: number) => n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`;
const fmtTime = (t?: string | null) => t ? new Date(t).toLocaleString() : '—';
const fmtValue = (v: unknown) => Array.isArray(v) ? `[${v.length} values]` : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);

function useActiveProject() {
  const { projectId } = useScope();
  return useProject(projectId);
}

/** Lifecycle stepper for the active project (data → validated → frozen version → simulated). */
function ActiveStepper() {
  // The list record carries latest version, run and validation; the detail record does not.
  const { projectId } = useScope();
  const projects = useProjects();
  const p = projects.data?.find(x => x.project_id === projectId);
  if (!p) return null;
  return <StudioStepper stages={stagesFor(p)} />;
}

function ErrorLine({ error }: { error: unknown }) {
  return error ? <p className="mt-2 text-sm text-red-300" role="alert">{errorText(error)}</p> : null;
}

function ReadOnlyNote({ project }: { project?: ProjectDetail }) {
  if (!project?.builtin) return null;
  return <p className="rounded-md border border-line bg-panel-2 px-3 py-2 text-sm text-ink-2">
    <Lock size={13} className="mr-1.5 inline" />The built-in HG-001 project is read-only. Duplicate it on the Projects screen to change its data.</p>;
}

function Layers({ counts }: { counts?: LayerCounts }) {
  return (
    <div className="grid grid-cols-3 gap-2 lg:grid-cols-6">
      {LAYERS.map(([id, label]) => {
        const c = counts?.[id];
        const tone = !c ? 'border-line text-ink-3' : c.errors ? 'border-red-500/50 text-red-300' : c.warnings ? 'border-amber-500/50 text-amber-300' : 'border-emerald-500/40 text-emerald-300';
        return (
          <div key={id} className={`rounded-md border bg-panel-2 px-3 py-2 ${tone}`}>
            <div className="text-[11px] font-semibold uppercase tracking-wider">{id} · {label}</div>
            <div className="mt-0.5 text-sm">{c ? `${c.errors} errors · ${c.warnings} warnings` : 'not run'}</div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- Header selector
export function ProjectSelector() {
  const projects = useProjects();
  const { projectId, versionId } = useScope();
  const setScope = useApp(s => s.setScope);
  const project = useProject(projectId);
  const current = projects.data?.find(p => p.project_id === projectId);
  // A remembered project that the API no longer finds (deleted here or in another tab) falls back to the built-in HG-001 instead of
  // leaving every screen empty.
  useEffect(() => { if (project.isError && projectId !== BUILTIN_PROJECT) setScope(BUILTIN_PROJECT, BUILTIN_VERSION); }, [project.isError, projectId, setScope]);
  return (
    <div className="flex items-center gap-1.5">
      <select className="max-w-48 rounded-md border border-line bg-panel-2 px-2 py-1 text-xs text-ink" aria-label="Active project" value={projectId}
        onChange={e => { const p = projects.data?.find(x => x.project_id === e.target.value); if (p) setScope(p.project_id, p.latest_version_id ?? undefined); }}>
        {!current && <option value={projectId}>Loading…</option>}
        {projects.data?.map(p => <option key={p.project_id} value={p.project_id}>{p.project_code} · {p.name}</option>)}
      </select>
      <select className="rounded-md border border-line bg-panel-2 px-2 py-1 text-xs text-ink" aria-label="Twin version" value={versionId ?? ''}
        onChange={e => setScope(projectId, e.target.value || undefined)} disabled={!project.data?.versions.length}>
        {!project.data?.versions.length && <option value="">no version</option>}
        {project.data?.versions.map(v => <option key={v.version_id} value={v.version_id}>v{v.version_number}{v.label !== `v${v.version_number}` ? ` ${v.label}` : ''}</option>)}
      </select>
    </div>
  );
}

/** Header subtitle: what the operator is looking at, never a hard-coded case. */
export function ScopeCaption() {
  const project = useActiveProject();
  const { versionId } = useScope();
  const v = project.data?.versions.find(x => x.version_id === versionId);
  if (!project.data) return <>Digital twin</>;
  return <>Digital twin · {project.data.project_code} {project.data.data_mode} case{v ? ` · v${v.version_number}` : ' · no frozen version'}</>;
}

/** Operational screens need a frozen version; say so instead of showing another project's data. */
export function NeedsVersion({ children }: { children: ReactNode }) {
  const { versionId } = useScope();
  const setScreen = useApp(s => s.setScreen);
  if (versionId) return <>{children}</>;
  return (
    <Card title="No twin version for this project" icon={Lock}>
      <p className="text-sm text-ink-2">This project has no frozen twin version yet, so there are no assets, scenarios or runs to show. Upload data, validate it and freeze a version first.</p>
      <div className="mt-3 flex gap-2"><Button onClick={() => setScreen('workspace')}>Data Workspace</Button><Button variant="outline" onClick={() => setScreen('validation')}>Data Validation</Button></div>
    </Card>
  );
}

// ---------------------------------------------------------------- Projects
export function Projects() {
  const [showArchived, setShowArchived] = useState(false);
  const [layout, setLayout] = useState<'cards' | 'table'>('cards');
  const projects = useProjects(showArchived);
  const client = useQueryClient();
  const { projectId } = useScope();
  const { setScope, setScreen } = useApp();
  const [form, setForm] = useState({ project_code: '', name: '', description: '', data_mode: 'synthetic' as 'synthetic' | 'measured' | 'mixed' });
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState<string>();
  const [deleting, setDeleting] = useState<ProjectListItem>();
  const refresh = () => client.invalidateQueries({ queryKey: ['projects'] });
  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key); setError(undefined);
    try { await fn(); await refresh(); emitAudio({ type: 'project.action', action: key, outcome: 'success' }); }
    catch (e) { setError(e); emitAudio({ type: 'project.action', action: key, outcome: 'failure' }); } finally { setBusy(undefined); }
  }
  return (
    <div className="space-y-4">
      <PageHeader title="Projects" eyebrow="Project Studio">
        <Segmented label="Layout" value={layout} onChange={setLayout} options={[{ id: 'cards', label: 'Gallery' }, { id: 'table', label: 'Table' }]} />
        <label className="flex items-center gap-1.5 text-sm text-ink-2"><input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} /> Show archived</label>
      </PageHeader>
      <Card title="Independent projects" icon={FolderKanban} subtitle="Each project has its own data, validation, versions, runs and AI context. Nothing is shared between projects.">
        {projects.isLoading ? <Empty>Loading projects…</Empty> : layout === 'cards' ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {projects.data?.map(p => {
              const stages = stagesFor(p);
              const active = p.project_id === projectId;
              return (
                <article key={p.project_id} className={`group flex flex-col gap-3 rounded-xl border bg-panel-2/60 p-3 transition-colors ${active ? 'border-accent shadow-[0_0_0_1px_var(--color-accent)]' : 'border-line hover:border-line-strong'}`}>
                  <ProjectThumb project={p} />
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono text-[11px] text-ink-3">{p.project_code}</div>
                      <h3 className="truncate font-display text-[15px] font-semibold text-ink" title={p.name}>{p.name}</h3>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {p.builtin && <Badge tone="violet">built-in</Badge>}
                        <Badge tone={p.data_mode === 'synthetic' ? 'slate' : 'cyan'}>{p.data_mode}</Badge>
                        <Badge tone={p.archived_at ? 'slate' : STATUS_TONE[p.status] ?? 'slate'}>{p.archived_at ? 'archived' : p.status.replace('_', ' ')}</Badge>
                      </div>
                    </div>
                    <LifecycleRing stages={stages} />
                  </div>
                  <dl className="grid grid-cols-3 gap-2 text-[11px]">
                    <div><dt className="text-ink-3">Datasets</dt><dd className="font-semibold tabular-nums text-ink">{p.builtin ? 'built-in' : p.dataset_count}</dd></div>
                    <div><dt className="text-ink-3">Version</dt><dd className="font-semibold text-ink">{p.latest_version ? `v${p.latest_version}` : '—'}</dd></div>
                    <div><dt className="text-ink-3">Latest run</dt><dd className="truncate font-semibold text-ink" title={p.latest_run ? `${p.latest_run.scenario_id} · ${p.latest_run.dispatch_mode}` : ''}>{p.latest_run ? p.latest_run.scenario_id : '—'}</dd></div>
                  </dl>
                  <div className="mt-auto flex items-center gap-1">
                    <Button variant={active ? 'outline' : 'primary'} className="flex-1 !py-1 text-xs" disabled={!!p.archived_at}
                      onClick={() => { setScope(p.project_id, p.latest_version_id ?? undefined); setScreen(p.latest_version_id ? 'overview' : 'workspace'); }}>
                      {active ? 'Active · open' : 'Open project'}</Button>
                    <Button variant="ghost" className="!px-2 !py-1" title="Duplicate" aria-label={`Duplicate ${p.project_code}`} disabled={!!busy}
                      onClick={() => act(`dup-${p.project_id}`, () => projectApi.duplicate(p.project_id, { name: `${p.name} (copy)` }))}><Copy size={14} /></Button>
                    {!p.builtin && !p.archived_at && <Button variant="ghost" className="!px-2 !py-1" title="Archive" aria-label={`Archive ${p.project_code}`} disabled={!!busy}
                      onClick={() => { if (confirm(`Archive ${p.project_code}? Its versions and runs stay readable.`)) void act(`arc-${p.project_id}`, async () => {
                        await projectApi.archive(p.project_id); if (p.project_id === projectId) setScope(BUILTIN_PROJECT, undefined); }); }}><Archive size={14} /></Button>}
                    {!p.builtin && <Button variant="ghost" className="!px-2 !py-1 text-crit hover:!text-crit" title="Delete permanently" aria-label={`Delete ${p.project_code}`}
                      data-delete-project={p.project_code} disabled={!!busy} onClick={() => setDeleting(p)}><Trash2 size={14} /></Button>}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto"><table className={TABLE}>
            <thead><tr><th>Code</th><th>Name</th><th>Data</th><th>Status</th><th>Datasets</th><th>Validation</th><th>Version</th><th>Latest run</th><th /></tr></thead>
            <tbody>
              {projects.data?.map(p => (
                <tr key={p.project_id} className={p.project_id === projectId ? 'bg-accent/5' : ''}>
                  <td className="font-mono text-xs">{p.project_code}</td>
                  <td>{p.name}{p.builtin && <span className="ml-1.5"><Badge tone="violet">built-in</Badge></span>}</td>
                  <td><Badge tone={p.data_mode === 'synthetic' ? 'slate' : 'cyan'}>{p.data_mode}</Badge></td>
                  <td><Badge tone={p.archived_at ? 'slate' : STATUS_TONE[p.status] ?? 'slate'}>{p.archived_at ? 'archived' : p.status.replace('_', ' ')}</Badge></td>
                  <td>{p.builtin ? '—' : p.dataset_count}</td>
                  <td>{p.latest_validation ? (p.latest_validation.ready ? <Badge tone="green">ready</Badge> : <Badge tone="amber">not ready</Badge>) : '—'}</td>
                  <td>{p.latest_version ? `v${p.latest_version}` : '—'}</td>
                  <td className="text-xs text-ink-3">{p.latest_run ? `${p.latest_run.scenario_id} · ${p.latest_run.dispatch_mode}` : '—'}</td>
                  <td className="whitespace-nowrap text-right">
                    <Button variant={p.project_id === projectId ? 'outline' : 'primary'} className="!px-2 !py-1 text-xs" disabled={!!p.archived_at}
                      onClick={() => { setScope(p.project_id, p.latest_version_id ?? undefined); setScreen(p.latest_version_id ? 'overview' : 'workspace'); }}>
                      {p.project_id === projectId ? 'Active' : 'Open'}</Button>
                    <Button variant="ghost" className="!px-2 !py-1" title="Duplicate" aria-label={`Duplicate ${p.project_code}`} disabled={!!busy}
                      onClick={() => act(`dup-${p.project_id}`, () => projectApi.duplicate(p.project_id, { name: `${p.name} (copy)` }))}><Copy size={14} /></Button>
                    {!p.builtin && !p.archived_at && <Button variant="ghost" className="!px-2 !py-1" title="Archive" aria-label={`Archive ${p.project_code}`} disabled={!!busy}
                      onClick={() => { if (confirm(`Archive ${p.project_code}? Its versions and runs stay readable.`)) void act(`arc-${p.project_id}`, async () => {
                        await projectApi.archive(p.project_id); if (p.project_id === projectId) setScope(BUILTIN_PROJECT, undefined); }); }}><Archive size={14} /></Button>}
                    {!p.builtin && <Button variant="ghost" className="!px-2 !py-1 text-crit hover:!text-crit" title="Delete permanently" aria-label={`Delete ${p.project_code}`}
                      data-delete-project={p.project_code} disabled={!!busy} onClick={() => setDeleting(p)}><Trash2 size={14} /></Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        {busy?.startsWith('dup-') && <p className="mt-2 text-sm text-ink-3" role="status">Duplicating… (HG-001 is duplicated by exporting its data kit and importing it, about 10 s)</p>}
        <ErrorLine error={error} />
      </Card>
      <DeleteProjectDialog project={deleting} onClose={() => setDeleting(undefined)} onDeleted={async p => {
        setDeleting(undefined); if (p.project_id === projectId) setScope(BUILTIN_PROJECT, undefined); await refresh();
        client.removeQueries({ queryKey: ['project', p.project_id] }); emitAudio({ type: 'project.action', action: 'delete', outcome: 'success' }); }} />
      <Card title="New project" icon={FolderKanban} subtitle="Starts empty. Download a template on the Data Workspace screen and upload your data. Missing inputs are never filled from HG-001.">
        <form className="grid gap-3 md:grid-cols-4" onSubmit={e => { e.preventDefault(); void act('create', async () => {
          const p = await projectApi.create({ name: form.name, data_mode: form.data_mode, ...(form.project_code ? { project_code: form.project_code.toUpperCase() } : {}), ...(form.description ? { description: form.description } : {}) });
          setScope(p.project_id, undefined); setScreen('workspace'); setForm({ project_code: '', name: '', description: '', data_mode: 'synthetic' }); }); }}>
          <label className="text-xs text-ink-3">Code (optional)<input className={input} placeholder="HG-003" pattern="[A-Za-z]{2,4}-[0-9]{3}" value={form.project_code} onChange={e => setForm({ ...form, project_code: e.target.value })} /></label>
          <label className="text-xs text-ink-3 md:col-span-2">Name<input className={input} required maxLength={120} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
          <label className="text-xs text-ink-3">Data mode<select className={input} value={form.data_mode} onChange={e => setForm({ ...form, data_mode: e.target.value as typeof form.data_mode })}>
            <option value="synthetic">synthetic</option><option value="measured">measured</option><option value="mixed">mixed</option></select></label>
          <label className="text-xs text-ink-3 md:col-span-3">Description<input className={input} maxLength={2000} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
          <div className="flex items-end"><Button type="submit" disabled={busy === 'create'} className="w-full">{busy === 'create' ? 'Creating…' : 'Create project'}</Button></div>
        </form>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- Data Workspace
/** Permanent delete of an uploaded project: lists what goes and asks for the project code before enabling the button. */
function DeleteProjectDialog({ project, onClose, onDeleted }: { project?: ProjectListItem; onClose: () => void; onDeleted: (p: ProjectListItem) => void | Promise<void> }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  // Stable handler: the Drawer re-focuses its first control whenever onClose changes, which would steal focus while typing.
  const latest = useRef({ busy, onClose }); latest.current = { busy, onClose };
  const close = useCallback(() => { if (latest.current.busy) return; setTyped(''); setError(undefined); latest.current.onClose(); }, []);
  if (!project) return null;
  const p = project, ok = typed.trim().toUpperCase() === p.project_code;
  const go = async () => {
    setBusy(true); setError(undefined);
    try { await projectApi.remove(p.project_id, p.project_code); setTyped(''); await onDeleted(p); }
    catch (e) { setError(e); emitAudio({ type: 'project.action', action: 'delete', outcome: 'failure' }); } finally { setBusy(false); }
  };
  return (
    <Drawer open side="center" width="w-[460px]" onClose={close} title={<span className="flex items-center gap-2 text-crit"><Trash2 size={15} />Delete project permanently?</span>}>
      <div className="space-y-3 p-4 text-sm text-ink-2" data-delete-dialog={p.project_code}>
        <p><span className="font-mono font-semibold text-ink">{p.project_code}</span> · <span className="text-ink">{p.name}</span></p>
        <p>This removes the project and everything that belongs to it. It cannot be undone:</p>
        <ul className="list-disc space-y-0.5 pl-5 text-xs">
          <li>{p.dataset_count} dataset{p.dataset_count === 1 ? '' : 's'}, uploaded files and approved assumptions</li>
          <li>{p.latest_version ? `${p.latest_version} frozen version${p.latest_version === 1 ? '' : 's'} and its asset registry` : 'No frozen versions'}</li>
          <li>{p.latest_run ? 'All simulation jobs, runs and comparisons' : 'Any simulation jobs (no runs yet)'}</li>
        </ul>
        <p className="text-xs text-ink-3">The built-in HG-001 project and other projects are not affected. Archive instead if you may need it again.</p>
        <label className="block text-xs text-ink-3">Type <span className="font-mono font-semibold text-ink">{p.project_code}</span> to confirm
          <input className={`${input} mt-1 font-mono`} value={typed} autoComplete="off" spellCheck={false} aria-label="Type the project code to confirm"
            onChange={e => setTyped(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && ok && !busy) void go(); }} /></label>
        <ErrorLine error={error} />
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="outline" onClick={close} disabled={busy}>Cancel</Button>
          <Button className="!bg-crit hover:!bg-crit/90" disabled={!ok || busy} onClick={() => void go()}><Trash2 size={14} />{busy ? 'Deleting…' : 'Delete permanently'}</Button>
        </div>
      </div>
    </Drawer>
  );
}

const TEMPLATES: [string, string, string][] = [
  ['blank', 'Blank CSV kit (ZIP)', 'Every dataset with headers, units and example rows removed'],
  ['xlsx', 'Blank Excel workbook', 'One sheet per table, dropdowns and column comments'],
  ['dictionary', 'Data dictionary', 'Columns, units, rules and requirement levels'],
  ['hg001', 'HG-001 example kit', 'Built-in case exported as a kit (round-trip reference)'],
  ['hg003', 'HG-003 example kit', '90 km² · 2×4 MW hydro · 6 MWp FPV · 30,000 people'],
  ['invalid', 'Invalid fixtures', 'Files that fail each validation layer, for testing'],
];

export function DataWorkspace() {
  const project = useActiveProject();
  const catalogue = useCatalogue();
  const client = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState<{ name: string; progress: number; status: string; detail?: string }[]>([]);
  const [drag, setDrag] = useState(false);
  const [preview, setPreview] = useState<{ path: string; data?: unknown; error?: unknown }>();
  const [filter, setFilter] = useState('');
  const p = project.data;
  const byPath = useMemo(() => new Map((p?.datasets ?? []).map(d => [d.path, d])), [p?.datasets]);
  const editable = !!p && !p.builtin && !p.archived_at;

  async function send(files: FileList | File[]) {
    if (!p || !editable) return;
    for (const file of Array.from(files)) {
      const idx = uploads.length;
      setUploads(u => [...u, { name: file.name, progress: 0, status: 'uploading' }]);
      const update = (patch: Partial<(typeof uploads)[number]>) => setUploads(u => u.map((x, i) => i === idx ? { ...x, ...patch } : x));
      try {
        const r = await uploadProjectFile(p.project_id, file, f => update({ progress: f, status: f >= 1 ? 'parsing' : 'uploading' }));
        const errors = r.datasets.reduce((n, d) => n + d.errors, 0), warnings = r.datasets.reduce((n, d) => n + d.warnings, 0);
        update({ progress: 1, status: r.status, detail: r.status === 'rejected' ? r.rejection ?? 'rejected' : `${r.datasets.length} datasets · ${errors} errors · ${warnings} warnings` });
        emitAudio({ type: 'project.action', action: 'upload', outcome: r.status === 'rejected' ? 'rejected' : 'success' });
      } catch (e) { update({ status: 'failed', detail: errorText(e) }); emitAudio({ type: 'project.action', action: 'upload', outcome: 'failure' }); }
    }
    await client.invalidateQueries({ queryKey: ['project', p.project_id] });
    await client.invalidateQueries({ queryKey: ['projects'] });
  }
  async function show(path: string) {
    if (!p) return;
    setPreview({ path });
    try { setPreview({ path, data: await datasetPreview(p.project_id, path, 20) }); } catch (e) { setPreview({ path, error: e }); }
  }
  async function remove(path: string) {
    if (!p || !confirm(`Remove ${path} from ${p.project_code}? The original upload stays in the file history.`)) return;
    await projectApi.deleteDataset(p.project_id, path).catch(() => undefined);
    await client.invalidateQueries({ queryKey: ['project', p.project_id] });
  }
  const rows = (catalogue.data?.datasets ?? []).filter(d => !filter || d.path.toLowerCase().includes(filter.toLowerCase()));
  const extra = (p?.datasets ?? []).filter(d => !catalogue.data?.datasets.some(c => c.path === d.path));
  const required = (catalogue.data?.datasets ?? []).filter(d => d.requirement === 'R');
  const missingRequired = required.filter(d => !byPath.has(d.path)).length;

  return (
    <div className="space-y-4">
      <PageHeader title="Data Workspace" eyebrow={p ? `${p.project_code} · ${p.name}` : 'Project Studio'} />
      <ActiveStepper />
      <ReadOnlyNote project={p} />
      <Card title="Templates and examples" icon={Download} subtitle={`HG-PDS v${catalogue.data?.schema_version ?? '1.0'} · kit root ${catalogue.data?.kit_root ?? ''}`}>
        <div className="grid gap-2 md:grid-cols-3">
          {TEMPLATES.map(([kind, title, hint]) => (
            <a key={kind} href={packageUrl(kind)} className="rounded-md border border-line bg-panel-2 px-3 py-2 hover:border-accent" download>
              <div className="flex items-center gap-1.5 text-sm font-medium text-ink"><Download size={13} />{title}</div>
              <div className="text-xs text-ink-3">{hint}</div>
            </a>
          ))}
        </div>
      </Card>
      {editable && (
        <Card title="Upload" icon={FileUp} subtitle="Individual CSV, XLSX, JSON, GeoJSON, GeoTIFF, PDF or image files, or a ZIP kit (≤100 MB). Files are checked before anything is stored as data.">
          <div onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={e => { e.preventDefault(); setDrag(false); void send(e.dataTransfer.files); }}
            className={`grid place-items-center rounded-lg border-2 border-dashed px-4 py-8 text-center ${drag ? 'border-accent bg-accent/5' : 'border-line'}`}>
            <FileUp className="mb-2 text-ink-3" />
            <p className="text-sm text-ink-2">Drop files here or <button className="text-accent underline" onClick={() => inputRef.current?.click()}>choose files</button></p>
            <input ref={inputRef} type="file" multiple className="hidden" aria-label="Choose files to upload"
              accept=".zip,.csv,.xlsx,.json,.geojson,.tif,.tiff,.pdf,.png,.jpg,.jpeg,.md,.txt" onChange={e => { if (e.target.files) void send(e.target.files); e.target.value = ''; }} />
          </div>
          {uploads.length > 0 && (
            <ul className="mt-3 space-y-1.5">
              {uploads.map((u, i) => (
                <li key={i} className="rounded-md border border-line bg-panel-2 px-3 py-1.5 text-sm">
                  <div className="flex justify-between gap-2"><span className="truncate">{u.name}</span>
                    <Badge tone={u.status === 'accepted' ? 'green' : u.status === 'rejected' || u.status === 'failed' ? 'red' : 'blue'}>{u.status}</Badge></div>
                  {u.status === 'uploading' && <div className="mt-1 h-1 rounded bg-panel-3"><div className="h-1 rounded bg-accent" style={{ width: `${Math.round(u.progress * 100)}%` }} /></div>}
                  {u.detail && <div className="mt-0.5 text-xs text-ink-3">{u.detail}</div>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      <Card title="Datasets" icon={ListChecks} subtitle={p?.builtin ? 'HG-001 data is the built-in synthetic dataset; export it with the HG-001 example kit.'
        : `${p?.datasets.length ?? 0} stored · ${missingRequired} of ${required.length} required datasets missing · R required · C conditional · O optional`}
        actions={<input className={`${input} !w-48 !py-1 text-xs`} placeholder="Filter paths" value={filter} onChange={e => setFilter(e.target.value)} aria-label="Filter datasets" />}>
        <div className="max-h-[480px] overflow-auto"><table className={TABLE}>
          <thead><tr><th>Req</th><th>Path</th><th>Format</th><th>Rows</th><th>Findings</th><th>Updated</th><th /></tr></thead>
          <tbody>
            {[...rows.map(c => ({ path: c.path, req: c.requirement, desc: c.description })), ...extra.map(d => ({ path: d.path, req: '·', desc: 'Not in the catalogue (document or extra file)' }))].map(r => {
              const d = byPath.get(r.path);
              const errs = d?.findings.filter(f => f.severity === 'error').length ?? 0, warns = d?.findings.filter(f => f.severity === 'warning').length ?? 0;
              return (
                <tr key={r.path} title={r.desc}>
                  <td><Badge tone={r.req === 'R' ? (d ? 'green' : 'red') : r.req === 'C' ? 'amber' : 'slate'}>{r.req}</Badge></td>
                  <td className="font-mono text-xs">{r.path}</td>
                  <td className="text-xs">{d?.format ?? <span className="text-ink-3">missing</span>}</td>
                  <td>{d?.row_count ?? (d ? '—' : '')}</td>
                  <td className="text-xs">{d ? (errs || warns ? <span className={errs ? 'text-red-300' : 'text-amber-300'}>{errs} errors · {warns} warnings</span> : <span className="text-emerald-300">clean</span>) : ''}</td>
                  <td className="text-xs text-ink-3">{d ? fmtTime(d.updated_at) : ''}</td>
                  <td className="whitespace-nowrap text-right">{d && <>
                    <Button variant="ghost" className="!px-2 !py-0.5 text-xs" onClick={() => void show(r.path)}>Preview</Button>
                    {editable && <Button variant="ghost" className="!px-2 !py-0.5" aria-label={`Remove ${r.path}`} onClick={() => void remove(r.path)}><Trash2 size={13} /></Button>}</>}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      </Card>
      {preview && (
        <Card title={`Preview · ${preview.path}`} actions={<Button variant="ghost" aria-label="Close preview" onClick={() => setPreview(undefined)}><X size={14} /></Button>}>
          {preview.error ? <ErrorLine error={preview.error} /> : !preview.data ? <Empty>Loading…</Empty> : <PreviewBody data={preview.data} />}
        </Card>
      )}
      {p && !p.builtin && (
        <Card title="Upload history" subtitle="Original files are kept unchanged in object storage.">
          {p.files.length === 0 ? <Empty>No uploads yet.</Empty> : (
            <table className={TABLE}><thead><tr><th>File</th><th>Size</th><th>Status</th><th>Datasets</th><th>By</th><th>When</th></tr></thead>
              <tbody>{p.files.map(f => (
                <tr key={f.file_id}><td>{f.filename}</td><td>{fmtBytes(Number(f.size_bytes))}</td>
                  <td><Badge tone={f.status === 'accepted' ? 'green' : 'red'}>{f.status}</Badge>{f.rejection && <div className="text-xs text-red-300">{f.rejection}</div>}</td>
                  <td>{f.dataset_paths?.length ?? 0}</td><td className="text-xs">{f.uploaded_by ?? '—'}</td><td className="text-xs text-ink-3">{fmtTime(f.uploaded_at)}</td></tr>))}</tbody>
            </table>
          )}
        </Card>
      )}
    </div>
  );
}

function PreviewBody({ data }: { data: unknown }) {
  const d = data as { preview?: unknown; row_count?: number | null };
  const rows = Array.isArray(d.preview) ? d.preview as Record<string, unknown>[] : null;
  if (rows && rows.length && typeof rows[0] === 'object') {
    const cols = Object.keys(rows[0]);
    return (
      <div className="max-h-96 overflow-auto">
        <p className="mb-2 text-xs text-ink-3">First {rows.length} of {d.row_count ?? rows.length} rows</p>
        <table className={TABLE}><thead><tr>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}>{cols.map(c => <td key={c} className="whitespace-nowrap font-mono text-xs">{r[c] === null ? <span className="text-ink-3">∅</span> : String(r[c])}</td>)}</tr>)}</tbody></table>
      </div>
    );
  }
  const text = JSON.stringify(d.preview, null, 2) ?? '';
  return <pre className="max-h-96 overflow-auto rounded-md bg-panel-2 p-3 text-xs text-ink-2">{text.length > 20000 ? `${text.slice(0, 20000)}\n… (truncated)` : text}</pre>;
}

// ---------------------------------------------------------------- Data Validation
export function DataValidation() {
  const project = useActiveProject();
  const client = useQueryClient();
  const setScope = useApp(s => s.setScope);
  const p = project.data;
  const report = p?.latest_validation ?? null;
  const [layer, setLayer] = useState('');
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [edits, setEdits] = useState<Record<string, { value: string; justification: string; selected: boolean }>>({});
  const editable = !!p && !p.builtin && !p.archived_at;
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: ['project', p?.project_id] }), client.invalidateQueries({ queryKey: ['projects'] })]);
  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key); setError(undefined);
    try { await fn(); await refresh(); emitAudio({ type: 'project.action', action: key, outcome: 'success' }); }
    catch (e) { setError(e); emitAudio({ type: 'project.action', action: key, outcome: 'failure' }); } finally { setBusy(undefined); }
  }
  const findings = (report?.findings ?? []).filter(f => !layer || f.layer === layer);
  const pending = report?.required_assumptions ?? [];
  const edit = (a: RequiredAssumption) => edits[a.parameter] ?? { value: Array.isArray(a.suggested_value) ? JSON.stringify(a.suggested_value) : String(a.suggested_value ?? ''), justification: '', selected: false };
  const parse = (raw: string, suggested: unknown): unknown => {
    if (Array.isArray(suggested)) return JSON.parse(raw);
    if (typeof suggested === 'number') { const n = Number(raw); if (!Number.isFinite(n)) throw new Error(`Not a number: ${raw}`); return n; }
    if (typeof suggested === 'boolean') return raw === 'true';
    return raw;
  };
  const selected = pending.filter(a => edit(a).selected);
  const stale = report && p && p.datasets.some(d => new Date(d.updated_at) > new Date(report.created_at ?? 0));

  return (
    <div className="space-y-4">
      <PageHeader title="Data Validation" eyebrow={p ? `${p.project_code} · ${p.name}` : 'Project Studio'}>
        {editable && <Button onClick={() => void act('validate', () => projectApi.validate(p.project_id))} disabled={!!busy || !p.datasets.length}>
          <ShieldCheck size={14} />{busy === 'validate' ? 'Validating…' : 'Run validation'}</Button>}
        {editable && <Button variant="outline" disabled={!!busy || !report?.ready || !!stale} title={report?.ready ? 'Freeze an immutable twin version' : 'Validation must be ready first'}
          onClick={() => void act('freeze', async () => { const v = await projectApi.freeze(p.project_id); setScope(p.project_id, v.version_id); })}>
          <Lock size={14} />{busy === 'freeze' ? 'Freezing…' : 'Freeze version'}</Button>}
      </PageHeader>
      <ActiveStepper />
      <ReadOnlyNote project={p} />
      <ErrorLine error={error} />
      <Card title="Six validation layers" icon={ShieldCheck} subtitle={report ? `Report ${fmtTime(report.created_at)} · ${report.ready ? 'ready to freeze' : 'not ready'}${stale ? ' · data changed since, re-run validation' : ''}` : 'No validation run yet'}>
        <Layers counts={report?.counts} />
        {report?.summary && Object.keys(report.summary).length > 0 && (
          <div className="mt-3 grid gap-x-6 text-sm md:grid-cols-2">
            <KeyValues rows={Object.entries(report.summary).slice(0, 14).map(([k, v]) => [k.replace(/_/g, ' '), fmtValue(v)])} />
          </div>
        )}
      </Card>
      <Card title={`Required assumptions (${pending.length})`} icon={CheckCircle2}
        subtitle="Engine inputs not supplied by the data. Nothing is applied until an engineer approves a value with a justification. Suggested values are references only."
        actions={editable && pending.length > 0 && <>
          <Button variant="ghost" className="text-xs" onClick={() => setEdits(Object.fromEntries(pending.map(a => [a.parameter, { ...edit(a), selected: true }])))}>Select all</Button>
          <Button className="text-xs" disabled={!selected.length || !!busy} onClick={() => void act('approve', async () => {
            const items = selected.map(a => { const e = edit(a); if (e.justification.trim().length < 3) throw new Error(`Justification required for ${a.parameter}`);
              return { parameter: a.parameter, value: parse(e.value, a.suggested_value), unit: a.unit ?? null, justification: e.justification.trim() }; });
            await projectApi.approve(p.project_id, items); setEdits({}); await projectApi.validate(p.project_id); })}>Approve {selected.length || ''} selected</Button></>}>
        {pending.length === 0 ? <Empty>{report ? 'No assumptions awaiting approval.' : 'Run validation to list required assumptions.'}</Empty> : (
          <div className="max-h-[420px] overflow-auto"><table className={TABLE}>
            <thead><tr><th /><th>Parameter</th><th>Value</th><th>Unit</th><th>Justification</th></tr></thead>
            <tbody>{pending.map(a => { const e = edit(a); const set = (patch: Partial<typeof e>) => setEdits(s => ({ ...s, [a.parameter]: { ...e, ...patch } }));
              return (
                <tr key={a.parameter}>
                  <td><input type="checkbox" aria-label={`Select ${a.parameter}`} checked={e.selected} disabled={!editable} onChange={x => set({ selected: x.target.checked })} /></td>
                  <td><div className="font-mono text-xs">{a.parameter}</div><div className="text-[11px] text-ink-3">{String(a.reason ?? a.source ?? a.file ?? '')}</div></td>
                  <td><input className={`${input} !w-36 !py-1 font-mono text-xs`} value={e.value} disabled={!editable} onChange={x => set({ value: x.target.value, selected: true })} aria-label={`Value for ${a.parameter}`} /></td>
                  <td className="text-xs">{a.unit ?? '—'}</td>
                  <td><input className={`${input} !py-1 text-xs`} placeholder="Why is this value appropriate?" value={e.justification} disabled={!editable}
                    onChange={x => set({ justification: x.target.value, selected: true })} aria-label={`Justification for ${a.parameter}`} /></td>
                </tr>); })}</tbody>
          </table></div>
        )}
      </Card>
      <Card title={`Findings (${report?.findings.length ?? 0})`} icon={ListChecks} actions={
        <select className={`${input} !w-40 !py-1 text-xs`} value={layer} onChange={e => setLayer(e.target.value)} aria-label="Filter by layer">
          <option value="">All layers</option>{LAYERS.map(([id, l]) => <option key={id} value={id}>{id} {l}</option>)}</select>}>
        {findings.length === 0 ? <Empty>No findings{layer ? ` in ${layer}` : ''}.</Empty> : <FindingsTable findings={findings} />}
      </Card>
      <Card title={`Approved assumptions (${p?.approvals.length ?? 0})`} subtitle="Stored with the approving user and justification; frozen into every version that uses them.">
        {!p?.approvals.length ? <Empty>None.</Empty> : (
          <div className="max-h-80 overflow-auto"><table className={TABLE}><thead><tr><th>Parameter</th><th>Value</th><th>Unit</th><th>Justification</th><th>By</th><th /></tr></thead>
            <tbody>{p.approvals.map(a => (
              <tr key={a.parameter}><td className="font-mono text-xs">{a.parameter}</td><td className="font-mono text-xs">{fmtValue(a.value)}</td><td className="text-xs">{a.unit ?? '—'}</td>
                <td className="text-xs">{a.justification}</td><td className="text-xs">{a.approved_by ?? '—'}<div className="text-ink-3">{fmtTime(a.approved_at)}</div></td>
                <td>{editable && <Button variant="ghost" className="!px-2 !py-0.5" aria-label={`Revoke ${a.parameter}`} onClick={() => void act('revoke', () => projectApi.revoke(p.project_id, a.parameter))}><X size={13} /></Button>}</td></tr>))}</tbody></table></div>
        )}
      </Card>
    </div>
  );
}

function FindingsTable({ findings }: { findings: Finding[] }) {
  return (
    <div className="max-h-[420px] overflow-auto"><table className={TABLE}>
      <thead><tr><th>Layer</th><th>Severity</th><th>Dataset</th><th>Record</th><th>Field</th><th>Message</th><th>Action</th></tr></thead>
      <tbody>{findings.slice(0, 500).map((f, i) => (
        <tr key={i}><td>{f.layer}</td><td><Badge tone={f.severity === 'error' ? 'red' : f.severity === 'warning' ? 'amber' : 'slate'}>{f.severity}</Badge></td>
          <td className="font-mono text-xs">{f.dataset ?? '—'}</td><td>{f.record ?? ''}</td><td className="font-mono text-xs">{f.field ?? ''}</td>
          <td className="text-xs">{f.message}</td><td className="text-xs text-ink-3">{f.action ?? ''}</td></tr>))}</tbody>
    </table>{findings.length > 500 && <p className="mt-2 text-xs text-ink-3">Showing 500 of {findings.length}.</p>}</div>
  );
}

// ---------------------------------------------------------------- Twin Configuration
export function TwinConfiguration() {
  const project = useActiveProject();
  const { versionId } = useScope();
  const version = useVersion(versionId);
  const scenarios = useScenarios();
  const setScope = useApp(s => s.setScope);
  const p = project.data;
  const v = version.data;
  const c = v?.configuration?.case as Record<string, Record<string, unknown>> | undefined;
  const sources = Object.entries(v?.source_ids ?? {});
  return (
    <div className="space-y-4">
      <PageHeader title="Twin Configuration" eyebrow={p ? `${p.project_code} · ${p.name}` : 'Project Studio'} />
      <ActiveStepper />
      <Card title="Versions" icon={Lock} subtitle="Frozen versions are immutable: data, approvals and the compiled engine bundle are fixed by hash.">
        {!p?.versions.length ? <Empty>No frozen version. Validate the project and freeze a version on Data Validation.</Empty> : (
          <table className={TABLE}><thead><tr><th>Version</th><th>Label</th><th>Bundle</th><th>Runs</th><th>By</th><th>Created</th><th /></tr></thead>
            <tbody>{p.versions.map(x => (
              <tr key={x.version_id} className={x.version_id === versionId ? 'bg-accent/5' : ''}>
                <td>v{x.version_number}</td><td>{x.label}</td><td className="font-mono text-xs">{x.bundle_sha256 ? x.bundle_sha256.slice(0, 12) : 'built-in'}</td>
                <td>{x.run_count}</td><td className="text-xs">{x.created_by ?? '—'}</td><td className="text-xs text-ink-3">{fmtTime(x.created_at)}</td>
                <td className="whitespace-nowrap"><Button variant={x.version_id === versionId ? 'outline' : 'primary'} className="!px-2 !py-0.5 text-xs" onClick={() => setScope(p.project_id, x.version_id)}>
                  {x.version_id === versionId ? 'Active' : 'Use'}</Button>{' '}
                  <Button variant="outline" className="!px-2 !py-0.5 text-xs" title="Data, approved assumptions, validation and run KPIs (print to PDF)" onClick={() => void openVersionReport(x.version_id, 'html')}>Report</Button>{' '}
                  <Button variant="outline" className="!px-2 !py-0.5 text-xs" title="Run KPIs for this version as CSV" onClick={() => void openVersionReport(x.version_id, 'csv')}>CSV</Button></td></tr>))}</tbody></table>
        )}
      </Card>
      {v && (
        <div className="grid gap-4 xl:grid-cols-2">
          <Card title={`Version v${v.version_number} summary`} icon={Settings2} subtitle={`Registry case ${v.registry_case}`}>
            <KeyValues rows={[
              ...Object.entries(v.summary ?? {}).slice(0, 16).map(([k, val]) => [k.replace(/_/g, ' '), fmtValue(val)] as [string, ReactNode]),
              ['bundle sha256', <span className="font-mono text-xs">{v.bundle_sha256 ?? 'built-in HG-001'}</span>],
              ['inputs sha256', <span className="font-mono text-xs">{v.normalized_sha256}</span>],
            ]} />
          </Card>
          <Card title="Scenarios" icon={Play} subtitle="Defined by the version's scenarios.json and events.csv">
            {!scenarios.data?.length ? <Empty>No scenarios.</Empty> : (
              <table className={TABLE}><thead><tr><th>ID</th><th>Name</th><th>Description</th></tr></thead>
                <tbody>{scenarios.data.map(s => <tr key={s.scenario_id}><td className="font-mono text-xs">{s.scenario_id}</td><td>{s.name}</td>
                  <td className="text-xs text-ink-3">{(s as { description?: string }).description ?? ''}</td></tr>)}</tbody></table>
            )}
          </Card>
          {c && (
            <Card title="Engine configuration (excerpt)" className="xl:col-span-2">
              <div className="grid gap-4 md:grid-cols-3">
                {Object.entries(c).filter(([, val]) => val && typeof val === 'object' && !Array.isArray(val)).slice(0, 9).map(([k, val]) => (
                  <div key={k}><div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-3">{k.replace(/_/g, ' ')}</div>
                    <KeyValues rows={Object.entries(val).slice(0, 10).map(([kk, vv]) => [kk.replace(/_/g, ' '), fmtValue(vv)])} /></div>
                ))}
              </div>
            </Card>
          )}
          {sources.length > 0 && (
            <Card title={`Asset identity map (${sources.length})`} subtitle="Engine slot code → project asset ID as uploaded" className="xl:col-span-2">
              <div className="grid max-h-72 gap-x-6 overflow-auto font-mono text-xs md:grid-cols-3">
                {sources.map(([slot, src]) => <div key={slot} className="flex justify-between border-b border-line py-0.5"><span className="text-ink-3">{slot}</span><span>{src}</span></div>)}
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Jobs
export function Jobs() {
  const { projectId, versionId } = useScope();
  const project = useActiveProject();
  const jobs = useJobs(projectId);
  const scenarios = useScenarios();
  const client = useQueryClient();
  const { setRun, setComparison, setScreen } = useApp();
  const [selected, setSelected] = useState<string>();
  const detail = useJob(selected);
  const [form, setForm] = useState({ scenario_id: 'SCN-001', mode: 'hybrid', duration_hours: 24, start_utc: '2025-06-01T00:00', compare: false });
  const [error, setError] = useState<unknown>();
  const refresh = () => client.invalidateQueries({ queryKey: ['jobs', projectId] });
  async function submit() {
    if (!versionId) return;
    setError(undefined);
    const base = { schema_version: '1.0.0', scenario_id: form.scenario_id, duration_hours: form.duration_hours, start_utc: new Date(`${form.start_utc}Z`).toISOString().replace('.000Z', 'Z') };
    try {
      const job = form.compare
        ? await submitJob(projectId, versionId, 'comparison', { ...base, modes: ['water_priority', 'grid_priority', 'hybrid'] })
        : await submitJob(projectId, versionId, 'run', { ...base, dispatch_mode: form.mode });
      setSelected(job.job_id); await refresh();
    } catch (e) { setError(e); }
  }
  const j = detail.data;
  const builtin = project.data?.builtin;
  return (
    <div className="space-y-4">
      <PageHeader title="Simulation Jobs" eyebrow={project.data ? `${project.data.project_code} · ${project.data.name}` : 'Project Studio'} />
      <ActiveStepper />
      {builtin && <p className="rounded-md border border-line bg-panel-2 px-3 py-2 text-sm text-ink-2">HG-001 runs execute directly from the run bar; jobs here are for project twins.</p>}
      {!builtin && (
        <Card title="New job" icon={Play} subtitle={versionId ? 'Runs against the active frozen version. Hourly simulation with water and energy conservation checks.' : 'Freeze a version first.'}>
          <div className="grid gap-3 md:grid-cols-6">
            <label className="text-xs text-ink-3">Scenario<select className={input} value={form.scenario_id} onChange={e => setForm({ ...form, scenario_id: e.target.value })}>
              {scenarios.data?.map(s => <option key={s.scenario_id} value={s.scenario_id}>{s.scenario_id} {s.name}</option>)}</select></label>
            <label className="text-xs text-ink-3">Mode<select className={input} value={form.mode} disabled={form.compare} onChange={e => setForm({ ...form, mode: e.target.value })}>
              {['water_priority', 'grid_priority', 'hybrid'].map(m => <option key={m}>{m}</option>)}</select></label>
            <label className="text-xs text-ink-3">Hours<input type="number" min={1} max={72} className={input} value={form.duration_hours} onChange={e => setForm({ ...form, duration_hours: Number(e.target.value) })} /></label>
            <label className="text-xs text-ink-3 md:col-span-2">Start (UTC, 2025)<input type="datetime-local" step={3600} min="2025-01-01T00:00" max="2025-12-28T00:00" className={input} value={form.start_utc} onChange={e => setForm({ ...form, start_utc: e.target.value })} /></label>
            <div className="flex flex-col justify-end gap-1">
              <label className="flex items-center gap-1.5 text-xs text-ink-2"><input type="checkbox" checked={form.compare} onChange={e => setForm({ ...form, compare: e.target.checked })} />Compare 3 modes</label>
              <Button disabled={!versionId} onClick={() => void submit()}>Submit</Button>
            </div>
          </div>
          <ErrorLine error={error} />
        </Card>
      )}
      <div className="grid gap-4 xl:grid-cols-[1fr_420px]">
        <Card title="Jobs" icon={ListChecks}>
          {!jobs.data?.length ? <Empty>No jobs yet.</Empty> : (
            <table className={TABLE}><thead><tr><th>Kind</th><th>Scenario</th><th>Status</th><th>Stage</th><th>Progress</th><th>Created</th><th /></tr></thead>
              <tbody>{jobs.data.map(x => (
                <tr key={x.job_id} className={`cursor-pointer ${x.job_id === selected ? 'bg-accent/5' : ''}`} onClick={() => setSelected(x.job_id)}>
                  <td>{x.kind}</td><td className="font-mono text-xs">{String(x.request.scenario_id)} {x.kind === 'run' ? String(x.request.dispatch_mode) : ''}</td>
                  <td><Badge tone={JOB_TONE[x.status]}>{x.status}{x.cancel_requested && x.status === 'running' ? ' (cancelling)' : ''}</Badge></td>
                  <td className="text-xs">{x.stage?.replace(/_/g, ' ') ?? '—'}</td>
                  <td className="w-28"><div className="h-1.5 rounded bg-panel-3"><div className="h-1.5 rounded bg-accent" style={{ width: `${Math.round(x.progress * 100)}%` }} /></div></td>
                  <td className="text-xs text-ink-3">{fmtTime(x.created_at)}</td>
                  <td className="whitespace-nowrap text-right" onClick={e => e.stopPropagation()}>
                    {(x.status === 'queued' || x.status === 'running') && <Button variant="ghost" className="!px-2 !py-0.5" aria-label="Cancel job" title="Cancel"
                      onClick={() => void projectApi.cancelJob(x.job_id).then(refresh)}><X size={13} /></Button>}
                    {(x.status === 'failed' || x.status === 'cancelled' || x.status === 'completed') && <Button variant="ghost" className="!px-2 !py-0.5" aria-label="Re-run job" title="Re-run"
                      onClick={() => void projectApi.rerunJob(x.job_id).then(n => { setSelected(n.job_id); return refresh(); })}><RotateCcw size={13} /></Button>}
                  </td>
                </tr>))}</tbody></table>
          )}
        </Card>
        <Card title="Job detail" subtitle={j ? j.job_id : 'Select a job'}>
          {!j ? <Empty>Select a job to see its log.</Empty> : (
            <div className="space-y-3">
              <KeyValues rows={[['status', <Badge tone={JOB_TONE[j.status]}>{j.status}</Badge>], ['stage', j.stage ?? '—'], ['progress', `${Math.round(j.progress * 100)} %`],
                ['started', fmtTime(j.started_at)], ['finished', fmtTime(j.finished_at)], ...(j.error ? [['error', <span className="text-red-300">{j.error}</span>] as [string, ReactNode]] : [])]} />
              {j.status === 'completed' && (
                <div className="flex flex-wrap gap-2">
                  {j.comparison_id ? <Button onClick={() => { setComparison(j.comparison_id!); setRun(j.result_run_ids?.[0]); setScreen('operations'); }}>Open comparison</Button>
                    : j.result_run_ids?.map(r => <Button key={r} onClick={() => { setRun(r); setScreen('overview'); }}>Open run</Button>)}
                </div>
              )}
              <ol className="max-h-80 space-y-1 overflow-auto rounded-md bg-panel-2 p-2 font-mono text-[11px]">
                {(j.logs ?? []).map((l, i) => <li key={i}><span className="text-ink-3">{new Date(l.at).toLocaleTimeString()}</span> <span className="text-accent">{l.stage}</span> {l.message}</li>)}
              </ol>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
