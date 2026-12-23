import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { ChevronDown, Columns2, Search, StickyNote, X } from 'lucide-react';
import { useAssets, useRegistryGraph, useSourceIds } from '../api.ts';
import { AssetPanel } from '../components/AssetPanel.tsx';
import { GLBoundary } from '../components/GLBoundary.tsx';
import { Badge, Card, Empty, PageHeader, Skeleton } from '../components/ui.tsx';
import { PHASE_NAME } from '../lib/gisStyle.ts';
import { PHASE_COLOR } from '../lib/palette.ts';
import type { AssetFeature } from '../lib/types.ts';
import { useApp } from '../store.ts';
import { RunBadges, useRunData } from './common.tsx';
import type { Neighbour } from '../components/AssetViewer.tsx';

const AssetViewer = lazy(() => import('../components/AssetViewer.tsx'));
const NOTES_KEY = 'hydrogrid.annotations';

/** U8 universal asset explorer: hierarchy, 3D viewer with connected infrastructure, inspector, comparison, notes. */
export function AssetExplorer() {
  const assets = useAssets();
  const graph = useRegistryGraph();
  const ids = useSourceIds();
  const { assetId, setAsset, projectId } = useApp();
  const { current } = useRunData();
  const [q, setQ] = useState('');
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [compareId, setCompareId] = useState<string>();
  const [comparing, setComparing] = useState(false);
  const features = assets.data?.features ?? [];
  const byCode = useMemo(() => new Map(features.map(f => [f.properties.asset_code, f])), [features]);
  const selected = features.find(f => f.id === assetId) ?? features.find(f => f.properties.asset_type === 'turbine') ?? features[0];
  // The inspector follows the viewer: with nothing selected yet, select the asset the viewer opened with.
  useEffect(() => { if (!assetId && selected) setAsset(selected.id); }, [assetId, selected, setAsset]);
  const neighbours = useMemo<Neighbour[]>(() => {
    if (!selected || !graph.data) return [];
    const code = new Map(graph.data.assets.map(a => [a.asset_id, a.asset_code]));
    const me = selected.properties.asset_code, out: Neighbour[] = [], seen = new Set<string>();
    for (const c of graph.data.connections) {
      const s = code.get(c.source_asset_id), t = code.get(c.target_asset_id);
      const other = s === me ? t : t === me ? s : undefined;
      const f = other ? byCode.get(other) : undefined;
      if (!f || seen.has(f.id) || hidden.has(f.properties.phase_id)) continue;
      seen.add(f.id);
      out.push({ f, relation: c.connection_type, direction: s === me ? 'out' : 'in' });
    }
    return out.slice(0, 14);
  }, [selected, graph.data, byCode, hidden]);
  const tree = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const match = (f: AssetFeature) => !needle || [f.properties.asset_code, f.properties.name, f.properties.asset_type, ids[f.properties.asset_code] ?? ''].some(v => v.toLowerCase().includes(needle));
    const phases = new Map<number, Map<string, AssetFeature[]>>();
    for (const f of features) {
      if (!match(f)) continue;
      const t = phases.get(f.properties.phase_id) ?? new Map<string, AssetFeature[]>();
      t.set(f.properties.asset_type, [...(t.get(f.properties.asset_type) ?? []), f]);
      phases.set(f.properties.phase_id, t);
    }
    return [...phases.entries()].sort((a, b) => a[0] - b[0]);
  }, [features, q, ids]);
  const pick = (id: string) => { if (comparing) { setCompareId(id); setComparing(false); } else setAsset(id); };
  const compare = features.find(f => f.id === compareId);
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Engineering" title="Asset explorer"><RunBadges /></PageHeader>
      {assets.isLoading ? <Skeleton className="h-[520px]" /> : !selected ? <Empty>No registry assets in this version.</Empty> : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[260px_minmax(0,1fr)_340px] [&>*]:min-w-0">
          <Card title="Hierarchy" subtitle={`${features.length} registry assets`}>
            <label className="relative block"><Search size={13} className="absolute left-2 top-2.5 text-ink-3" aria-hidden />
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="Filter by ID, name or type" aria-label="Filter assets" className="w-full rounded-md border border-line bg-panel-2 py-1.5 pl-7 pr-2 text-xs text-ink" /></label>
            {comparing && <p className="mt-2 rounded bg-accent/10 px-2 py-1 text-[11px] text-accent">Pick an asset to compare with {ids[selected.properties.asset_code] ?? selected.properties.asset_code}</p>}
            <div className="mt-2 max-h-[600px] space-y-1 overflow-auto pr-1 text-[12px]">
              {tree.map(([phase, types]) => (
                <details key={phase} open className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded px-1 py-1 font-semibold text-ink hover:bg-panel-2">
                    <ChevronDown size={12} className="transition-transform group-[:not([open])]:-rotate-90" />
                    <i className="h-2 w-2 rounded-full" style={{ background: PHASE_COLOR[phase] }} />P{phase} {PHASE_NAME[phase]}
                    <input type="checkbox" className="ml-auto" checked={!hidden.has(phase)} title="Show this layer's assets in the viewer" aria-label={`Show phase ${phase} in viewer`}
                      onClick={e => e.stopPropagation()} onChange={e => { const n = new Set(hidden); if (e.target.checked) n.delete(phase); else n.add(phase); setHidden(n); }} />
                  </summary>
                  {[...types.entries()].map(([type, list]) => (
                    <div key={type} className="ml-4">
                      <div className="px-1 pt-1 text-[10.5px] uppercase tracking-wider text-ink-3">{type.replace(/_/g, ' ')} · {list.length}</div>
                      {list.map(f => (
                        <button key={f.id} onClick={() => pick(f.id)} title={f.properties.name}
                          className={`block w-full truncate rounded px-1.5 py-0.5 text-left ${f.id === selected.id ? 'bg-accent/15 text-accent' : f.id === compareId ? 'bg-violet-400/15 text-violet-300' : 'text-ink-2 hover:bg-panel-2 hover:text-ink'}`}>
                          {ids[f.properties.asset_code] ?? f.properties.asset_code}<span className="ml-1 text-ink-3">{f.properties.name}</span>
                        </button>
                      ))}
                    </div>
                  ))}
                </details>
              ))}
            </div>
          </Card>
          <div className="min-w-0 space-y-4">
            <GLBoundary height={520} what="Asset viewer"><Suspense fallback={<Skeleton className="h-[520px]" />}>
              <AssetViewer asset={selected} neighbours={neighbours} step={current} sourceIds={ids} onSelect={pick} />
            </Suspense></GLBoundary>
            <div className="flex flex-wrap gap-2">
              <button onClick={() => setComparing(!comparing)} className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${comparing ? 'border-accent text-accent' : 'border-line-strong text-ink-2 hover:text-ink'}`}>
                <Columns2 size={13} />{comparing ? 'Cancel compare' : 'Compare with…'}</button>
              {compare && <button onClick={() => setCompareId(undefined)} className="inline-flex items-center gap-1 rounded-lg border border-line-strong px-2 py-1.5 text-xs text-ink-3 hover:text-ink"><X size={12} />Clear comparison</button>}
            </div>
            {compare && <Compare a={selected} b={compare} ids={ids} />}
            <Notes key={`${projectId}:${selected.properties.asset_code}`} projectId={projectId} code={selected.properties.asset_code} />
          </div>
          <AssetPanel step={current} />
        </div>
      )}
    </div>
  );
}

/** Side-by-side registry specification of two assets (only fields present in the registry). */
function Compare({ a, b, ids }: { a: AssetFeature; b: AssetFeature; ids: Record<string, string> }) {
  const keys = [...new Set([...Object.keys(a.properties.design_parameters), ...Object.keys(b.properties.design_parameters)])].sort();
  const row = (f: AssetFeature, k: string) => { const v = f.properties.design_parameters[k]; return v == null ? <span className="text-ink-3">—</span> : String(v); };
  return (
    <Card icon={Columns2} title="Side-by-side comparison" subtitle="Registry design parameters as stored; blanks mean the parameter is not recorded for that asset">
      <table className="w-full text-left text-[12px]">
        <thead className="text-[11px] uppercase tracking-wide text-ink-3"><tr><th className="py-1 pr-3">Field</th><th className="pr-3 text-accent">{ids[a.properties.asset_code] ?? a.properties.asset_code}</th><th className="text-violet-300">{ids[b.properties.asset_code] ?? b.properties.asset_code}</th></tr></thead>
        <tbody className="tabular-nums text-ink-2">
          {[['name', a.properties.name, b.properties.name], ['type', a.properties.asset_type, b.properties.asset_type], ['phase', `P${a.properties.phase_id}`, `P${b.properties.phase_id}`],
            ['criticality', a.properties.criticality, b.properties.criticality], ['provenance', a.properties.provenance, b.properties.provenance]].map(([k, x, y]) => (
            <tr key={k} className="border-t border-line"><td className="py-1 pr-3 text-ink-3">{k}</td><td className="pr-3">{x}</td><td>{y}</td></tr>))}
          {keys.map(k => <tr key={k} className="border-t border-line"><td className="py-1 pr-3 text-ink-3">{k}</td><td className="pr-3">{row(a, k)}</td><td>{row(b, k)}</td></tr>)}
        </tbody>
      </table>
    </Card>
  );
}

/** Local annotations: stored only in this browser, per project and asset; never sent to the server or the AI. */
function Notes({ projectId, code }: { projectId: string; code: string }) {
  const key = `${projectId}:${code}`;
  const read = () => { try { return (JSON.parse(localStorage.getItem(NOTES_KEY) ?? '{}') as Record<string, string>)[key] ?? ''; } catch { return ''; } };
  const [text, setText] = useState(read);
  const save = (v: string) => {
    setText(v);
    try { const all = JSON.parse(localStorage.getItem(NOTES_KEY) ?? '{}') as Record<string, string>; if (v) all[key] = v; else delete all[key]; localStorage.setItem(NOTES_KEY, JSON.stringify(all)); } catch { /* storage full or blocked */ }
  };
  return (
    <Card icon={StickyNote} title="Annotation" subtitle="Saved in this browser only; not shared, not sent to the server or the assistant" actions={text ? <Badge tone="slate">saved locally</Badge> : undefined}>
      <textarea value={text} onChange={e => save(e.target.value)} rows={3} maxLength={2000} placeholder="Add a note for this asset…" aria-label="Asset annotation"
        className="w-full rounded-md border border-line bg-panel-2 px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-3" />
    </Card>
  );
}
