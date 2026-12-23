import { Suspense, lazy, useMemo, useState, type ReactNode } from 'react';
import { BarChart3, Boxes, Layers, Map as MapIcon } from 'lucide-react';
import { useAnomalies, useAssets, useRegistryGraph, useSourceIds, useTerrain } from '../api.ts';
import { activeAt } from '../lib/health.ts';
import { useApp } from '../store.ts';
import type { Step } from '../lib/types.ts';
import { AssetPanel } from './AssetPanel.tsx';
import { Skeleton } from './ui.tsx';
import { GLBoundary } from './GLBoundary.tsx';

const loadMap = () => import('./GisMap.tsx');
const GisMap = lazy(() => loadMap().then(m => ({ default: m.GisMap })));
const SiteBlock = lazy(() => import('./SiteBlock.tsx'));

export type PhaseView = 'analytical' | 'site' | 'map';

/**
 * U5 phase workspace switcher: the same selected hour shown as analytics, as the phase-focused site block, or on the GIS
 * map. Selection is shared through the app store, so picking an asset in any view selects it everywhere.
 */
export function PhaseWorkspace({ phase, step, analytical, height = 560 }: { phase: number; step?: Step; analytical: ReactNode; height?: number }) {
  const [view, setView] = useState<PhaseView>('analytical');
  const [all, setAll] = useState(false);
  const VIEWS: [PhaseView, string, typeof Boxes][] = [['analytical', 'Analytical', BarChart3], ['site', 'Site block', Boxes], ['map', 'Geographic', MapIcon]];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1 rounded-lg border border-line-strong bg-panel/70 p-1" role="tablist" aria-label="Workspace view">
          {VIEWS.map(([id, label, Icon]) => (
            <button key={id} role="tab" aria-selected={view === id} onClick={() => setView(id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${view === id ? 'bg-accent/15 text-accent' : 'text-ink-3 hover:text-ink'}`}>
              <Icon size={13} aria-hidden />{label}
            </button>
          ))}
        </div>
        {view !== 'analytical' && <>
          <button onClick={() => setAll(!all)} aria-pressed={all}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line-strong bg-panel/70 px-2.5 py-1.5 text-xs font-medium text-ink-2 hover:border-accent hover:text-ink">
            <Layers size={13} />{all ? 'Showing all phases' : `Phase ${phase} assets only`}
          </button>
          <span className="text-[11px] text-ink-3">Selection is shared across views and screens</span>
        </>}
      </div>
      {view === 'analytical' ? analytical : <PhaseStage phase={phase} step={step} view={view} height={height} all={all} />}
    </div>
  );
}

function PhaseStage({ phase, step, view, height, all }: { phase: number; step?: Step; view: 'site' | 'map'; height: number; all: boolean }) {
  const assets = useAssets();
  const { assetId, setAsset, runId, step: hour } = useApp();
  const anomalies = useAnomalies(runId);
  const alarms = useMemo(() => activeAt(anomalies.data ?? [], hour), [anomalies.data, hour]);
  const alarmCodes = useMemo(() => new Set(alarms.map(a => a.asset_code)), [alarms]);
  const terrain = useTerrain();
  const graph = useRegistryGraph();
  const ids = useSourceIds();
  const connections = useMemo(() => {
    const code = new Map((graph.data?.assets ?? []).map(a => [a.asset_id, a.asset_code]));
    return (graph.data?.connections ?? []).map(c => ({ source: code.get(c.source_asset_id) ?? '', target: code.get(c.target_asset_id) ?? '', type: c.connection_type }));
  }, [graph.data]);
  const mapFeatures = useMemo(() => (assets.data?.features ?? []).filter(f => all || f.properties.phase_id === phase || f.properties.asset_type === 'reservoir'), [assets.data, all, phase]);
  if (!assets.data) return <div style={{ height }}><Skeleton className="h-full w-full" /></div>;
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_320px] [&>*]:min-w-0">
      <div className="relative">
        <GLBoundary key={view} height={height} what={view === 'site' ? 'Site block' : 'GIS map'}><Suspense fallback={<div style={{ height }}><Skeleton className="h-full w-full" /></div>}>
          {view === 'site'
            ? <SiteBlock features={assets.data.features} focusPhase={all ? undefined : phase} step={step} terrain={terrain.data} selectedId={assetId} onSelect={setAsset} sourceIds={ids} alarms={alarmCodes} connections={connections} height={height} />
            : <GisMap features={mapFeatures} step={step} selectedId={assetId} onSelect={setAsset} alarms={alarms} height={height} />}
        </Suspense></GLBoundary>
      </div>
      <AssetPanel step={step} />
    </div>
  );
}
