import { Suspense, lazy, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, AlertOctagon, ArrowRight, BatteryCharging, Boxes, ChevronDown, Database, Expand, EyeOff, Gauge, GitBranch, GripHorizontal, LineChart, Map as MapIcon, Shrink } from 'lucide-react';
import { useAnomalies, useAssets, usePlantRatings, useRegistryGraph, useSourceIds, useTerrain } from '../api.ts';
import { activeAt, CATEGORY_LABEL } from '../lib/health.ts';
import { useApp } from '../store.ts';
import { AssetPanel } from '../components/AssetPanel.tsx';
import { GLBoundary } from '../components/GLBoundary.tsx';
import { TimeChart } from '../components/Chart.tsx';
import { Button, Card, Empty, PageHeader, Stat, Status } from '../components/ui.tsx';
import { ENTITY } from '../lib/palette.ts';
import { istLabel, mcm, mw, mwh, pct, signedMwh, m3 } from '../lib/format.ts';
import { PHASE_COLOR } from '../lib/palette.ts';
import type { Step } from '../lib/types.ts';
import { RunBadges, useRunData } from './common.tsx';

// Cesium (≈4 MB) is its own chunk: KPIs and charts render while the map loads. The download starts as soon as this
// screen's module loads, in parallel with the asset registry request, instead of after it.
const loadMap = import('../components/GisMap.tsx');
const GisMap = lazy(() => loadMap.then(m => ({ default: m.GisMap })));
const SiteBlock = lazy(() => import('../components/SiteBlock.tsx'));
type Stage = 'site' | 'map';

export function Overview() {
  const assets = useAssets();
  const { assetId, setAsset, setScreen } = useApp();
  const { run, series, current, step } = useRunData();
  const anomalies = useAnomalies(run?.simulation_run_id);
  const alarms = useMemo(() => activeAt(anomalies.data ?? [], step), [anomalies.data, step]);
  const terrain = useTerrain();
  const graph = useRegistryGraph();
  const ids = useSourceIds();
  const [stage, setStage] = useState<Stage>('site');
  const [more, setMore] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const k = run?.kpis;
  const alarmCodes = useMemo(() => new Set(alarms.map(a => a.asset_code)), [alarms]);
  const connections = useMemo(() => {
    const code = new Map((graph.data?.assets ?? []).map(a => [a.asset_id, a.asset_code]));
    return (graph.data?.connections ?? []).map(c => ({ source: code.get(c.source_asset_id) ?? '', target: code.get(c.target_asset_id) ?? '', type: c.connection_type }));
  }, [graph.data]);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen().then(() => setFull(true)).catch(() => undefined);
  };
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement && document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="System · command centre" title="Integrated digital twin"><RunBadges /></PageHeader>
      {k && (
        <>
          {/* Primary readings first: storage, renewable output, grid exchange, demand satisfaction. */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            <Stat accent={ENTITY.upper} label="Upper reservoir (final)" value={mcm(k.upper_final_m3, 1)} hint={`lower ${mcm(k.lower_final_m3)}`} />
            <Stat accent={ENTITY.solar} label="Renewable generation" value={mwh(k.hydro_generation_wh + k.solar_generation_wh)} hint={`hydro ${mwh(k.hydro_generation_wh)} · solar ${mwh(k.solar_generation_wh)}`} />
            <Stat accent={k.net_export_wh >= 0 ? ENTITY.export : ENTITY.import} label="Net grid exchange" value={signedMwh(k.net_export_wh)} hint="run total · + export / − import" />
            <Stat label="Water demand met" value={pct(k.water_demand_fulfilment)} tone={k.water_shortfall_m3 > 0 ? 'bad' : 'good'} hint={k.water_shortfall_m3 > 0 ? `${m3(k.water_shortfall_m3)} short` : 'all priorities served'} />
            <Stat label="Electricity served" value={pct(k.electrical_demand_fulfilment)} tone={k.unserved_electricity_wh > 0.5 ? 'bad' : 'good'} hint={k.unserved_electricity_wh > 0.5 ? `${mwh(k.unserved_electricity_wh)} unserved` : 'no unserved load'} />
          </div>
          <button onClick={() => setMore(!more)} className="inline-flex items-center gap-1 text-xs text-ink-3 hover:text-ink" aria-expanded={more}>
            <ChevronDown size={13} className={more ? '' : '-rotate-90'} /> Secondary metrics</button>
          {more && <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat accent={ENTITY.hydro} label="Hydro generation" value={mwh(k.hydro_generation_wh)} hint="run total" />
            <Stat accent={ENTITY.solar} label="Solar generation" value={mwh(k.solar_generation_wh)} hint="run total" />
            <Stat accent={ENTITY.pump} label="Return pumping" value={mwh(k.return_pump_consumption_wh)} hint={`recoverable ≈ ${mwh(k.recoverable_from_pumped_water_wh)}`} />
            <Stat label="Water pumped up" value={m3(k.pumped_from_lower_m3)} hint="lower → upper" />
          </div>}
        </>
      )}
      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        <div ref={stageRef} className={`relative ${full ? 'bg-canvas' : ''}`}>
          <div className="absolute left-3 top-3 z-10 flex items-center gap-1 rounded-lg border border-line-strong bg-panel/85 p-1 backdrop-blur" role="tablist" aria-label="Stage view">
            {([['site', 'Site block', Boxes], ['map', 'GIS map', MapIcon]] as [Stage, string, typeof Boxes][]).map(([id, label, Icon]) => (
              <button key={id} role="tab" aria-selected={stage === id} onClick={() => setStage(id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${stage === id ? 'bg-accent/20 text-accent' : 'text-ink-2 hover:text-ink'}`}><Icon size={13} />{label}</button>
            ))}
            <button onClick={toggleFull} className="ml-1 grid h-7 w-7 place-items-center rounded-md text-ink-2 hover:bg-panel-3 hover:text-ink" aria-label={full ? 'Exit fullscreen exploration' : 'Fullscreen exploration'} title="Fullscreen exploration">
              {full ? <Shrink size={13} /> : <Expand size={13} />}</button>
          </div>
          {assets.data ? (
            <GLBoundary key={stage} height={640} what={stage === 'site' ? 'Site block' : 'GIS map'}><Suspense fallback={<div className="skeleton grid h-[640px] place-items-center text-xs text-ink-3" role="status">Loading {stage === 'site' ? '3D site block' : 'map'}…</div>}>
              {stage === 'site'
                ? <SiteBlock features={assets.data.features} step={current} terrain={terrain.data} selectedId={assetId} onSelect={setAsset} sourceIds={ids} alarms={alarmCodes} connections={connections} height={full ? window.innerHeight : 640} />
                : <GisMap features={assets.data.features} step={current} selectedId={assetId} onSelect={setAsset} alarms={alarms} height={full ? window.innerHeight : 640} />}
            </Suspense></GLBoundary>)
            : <Empty>{assets.isError ? 'Asset registry unavailable — is the API running?' : 'Loading registry…'}</Empty>}
          {current && <FloatingPanel title="This hour" initial={{ x: 12, y: 56 }}>
            <div className="font-mono text-[10.5px] text-ink-3">{istLabel(current.timestamp_utc)}</div>
            <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-[11.5px]">
              <span className="text-ink-3">Hydro</span><span className="text-right tabular-nums text-ink">{mw(current.hydro_power_w)}</span>
              <span className="text-ink-3">Solar</span><span className="text-right tabular-nums text-ink">{mw(current.solar_ac_w)}</span>
              <span className="text-ink-3">Pumping</span><span className="text-right tabular-nums text-ink">{mw(current.pump_power_w)}</span>
              <span className="text-ink-3">{current.import_w > 0 ? 'Import' : 'Export'}</span><span className="text-right tabular-nums text-ink">{mw(current.import_w > 0 ? current.import_w : current.export_w)}</span>
              <span className="text-ink-3">Rain</span><span className="text-right tabular-nums text-ink">{current.rainfall_mm.toFixed(1)} mm</span>
              <span className="text-ink-3">Alarms</span><span className={`text-right tabular-nums ${alarms.length ? 'text-red-300' : 'text-ink'}`}>{alarms.length}</span>
            </div>
          </FloatingPanel>}
        </div>
        <div className="space-y-4">
          {current && <SystemNow s={current} />}
          <Card icon={AlertOctagon} title="Active detector alarms" bodyClassName="p-3">
            {alarms.length ? (
              <ul className="space-y-1.5">{alarms.map(a => (
                <li key={a.anomaly_id}>
                  <button className="w-full rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-left text-xs hover:bg-red-500/15"
                    onClick={() => setAsset(assets.data?.features.find(f => f.properties.asset_code === a.asset_code)?.id)}>
                    <Status kind="alarm" pulse>{a.severity}</Status>
                    <div className="mt-0.5 text-ink">{CATEGORY_LABEL[a.category]}</div>
                    <div className="font-mono text-[11px] text-ink-3">{ids[a.asset_code] ?? a.asset_code}</div>
                  </button>
                </li>
              ))}</ul>
            ) : <div className="flex items-center gap-2 text-xs text-ink-3"><Status kind="ok">No active alarm this hour</Status></div>}
          </Card>
          <AssetPanel step={current} />
        </div>
      </div>
      {current && <Dependencies s={current} onGo={setScreen} />}
      {series && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card icon={Database} title="Reservoir storage" subtitle="End of hour">
            <TimeChart labels={series.labels} step={step} yName="Upper MCM" y2Name="Lower MCM" series={[
              { name: 'Upper', data: series.upperMcm, color: ENTITY.upper }, { name: 'Lower', data: series.lowerMcm, color: ENTITY.lower, axis: 1 }]} />
          </Card>
          <Card icon={Activity} title="Power balance" subtitle="Sources stacked; pumping and export as lines">
            <TimeChart labels={series.labels} step={step} yName="MW" series={[
              { name: 'Hydro', data: series.hydroMw, color: ENTITY.hydro, type: 'bar', stack: 'gen' },
              { name: 'Solar', data: series.solarMw, color: ENTITY.solar, type: 'bar', stack: 'gen' },
              { name: 'Import', data: series.importMw, color: ENTITY.import, type: 'bar', stack: 'gen' },
              { name: 'Return pumps', data: series.pumpMw, color: ENTITY.pump },
              { name: 'Export', data: series.exportMw, color: ENTITY.export }]} />
          </Card>
        </div>
      )}
      <Card icon={LineChart} title="Forecast preview" subtitle="Inflow, solar and demand forecasts are produced on request in Operations and Simulation"
        actions={<Button variant="outline" onClick={() => setScreen('operations')}>Open forecasts <ArrowRight size={13} /></Button>}>
        <p className="text-xs text-ink-3">No forecast is shown here until one has been generated for this run: the Overview never displays a projection that was not computed.</p>
      </Card>
      {run && <p className="text-xs leading-relaxed text-ink-3">Limitations: {run.limitations.join(' ')}</p>}
    </div>
  );
}

/** Small floating overlay panel on the stage: drag by its handle, collapse, or hide (restore from the chip). */
function FloatingPanel({ title, children, initial }: { title: string; children: ReactNode; initial: { x: number; y: number } }) {
  const [pos, setPos] = useState(initial);
  const [open, setOpen] = useState(true);
  const [hidden, setHidden] = useState(false);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  if (hidden) return <button onClick={() => setHidden(false)} className="absolute z-10 rounded-full border border-line-strong bg-panel/85 px-2.5 py-1 text-[11px] text-ink-2 backdrop-blur hover:text-ink" style={{ left: initial.x, top: initial.y }}>Show “{title}”</button>;
  return (
    <div className="glass absolute z-10 w-52 rounded-lg border border-line-strong text-xs shadow-xl" style={{ left: pos.x, top: pos.y }}>
      <div className="flex cursor-move touch-none items-center gap-1.5 border-b border-line/70 px-2 py-1.5"
        onPointerDown={e => { (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y }; }}
        onPointerMove={e => { if (drag.current) setPos({ x: Math.max(0, e.clientX - drag.current.dx), y: Math.max(0, e.clientY - drag.current.dy) }); }}
        onPointerUp={() => { drag.current = null; }}>
        <GripHorizontal size={12} className="text-ink-3" aria-hidden />
        <span className="flex-1 font-semibold text-ink">{title}</span>
        <button className="rounded p-0.5 text-ink-3 hover:text-ink" onClick={() => setOpen(!open)} aria-label={open ? 'Collapse panel' : 'Expand panel'}><ChevronDown size={12} className={open ? '' : '-rotate-90'} /></button>
        <button className="rounded p-0.5 text-ink-3 hover:text-ink" onClick={() => setHidden(true)} aria-label="Hide panel"><EyeOff size={12} /></button>
      </div>
      {open && <div className="p-2">{children}</div>}
    </div>
  );
}

/** Cross-phase chain at the selected hour: how water and energy hand over between the four phases (engine values only). */
function Dependencies({ s, onGo }: { s: Step; onGo: (id: 'watershed' | 'generation' | 'electrical' | 'water') => void }) {
  const delivered = Object.values(s.supply ?? {}).reduce((a, e) => a + (e?.delivered_m3 ?? 0), 0);
  const nodes: { id: 'watershed' | 'generation' | 'electrical' | 'water'; phase: number; title: string; value: string; note: string }[] = [
    { id: 'watershed', phase: 1, title: 'Watershed', value: `${(s.natural_inflow_m3 / 3600).toFixed(1)} m³/s`, note: `inflow · upper ${mcm(s.upper_storage_end_m3, 1)}` },
    { id: 'generation', phase: 2, title: 'Generation', value: mw(s.hydro_power_w + s.solar_ac_w), note: `turbines ${s.hydro_flow_m3_s.toFixed(1)} m³/s · solar ${mw(s.solar_ac_w)}` },
    { id: 'electrical', phase: 3, title: 'Electrical', value: s.import_w > 0 ? `−${mw(s.import_w)}` : `+${mw(s.export_w)}`, note: s.import_w > 0 ? 'importing from grid' : 'exporting to grid' },
    { id: 'water', phase: 4, title: 'Water', value: `${(delivered / 3600).toFixed(2)} m³/s`, note: s.pump_flow_m3_s > 0 ? `returning ${s.pump_flow_m3_s.toFixed(1)} m³/s uphill` : 'no return pumping' },
  ];
  return (
    <Card icon={GitBranch} title="Cross-phase dependencies" subtitle="Water and energy hand-over at the selected hour" bodyClassName="p-3">
      <div className="flex flex-col items-stretch gap-2 md:flex-row md:items-center">
        {nodes.map((n, i) => (
          <div key={n.id} className="flex flex-1 items-center gap-2">
            <button onClick={() => onGo(n.id)} className="group flex-1 rounded-lg border bg-panel-2/60 p-2.5 text-left transition-colors hover:bg-panel-3/70" style={{ borderColor: `${PHASE_COLOR[n.phase]}55` }}>
              <div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: PHASE_COLOR[n.phase] }}>P{n.phase} {n.title}</div>
              <div className="font-display text-lg font-semibold tabular-nums text-ink">{n.value}</div>
              <div className="truncate text-[11px] text-ink-3">{n.note}</div>
            </button>
            {i < nodes.length - 1 && <ArrowRight size={16} className="hidden shrink-0 text-ink-3 md:block" aria-hidden />}
          </div>
        ))}
      </div>
      {s.pump_flow_m3_s > 0 && <p className="mt-2 text-[11px] text-ink-3">Return pumping closes the loop: P4 lifts water back to the upper reservoir, arriving at the next timestep (P1).</p>}
    </Card>
  );
}

/** Live values at the selected hour, straight from the engine step record. */
function SystemNow({ s }: { s: Step }) {
  const r = usePlantRatings();
  const rows: { label: string; value: string; color: string; frac?: number }[] = [
    { label: 'Hydro', value: mw(s.hydro_power_w), color: ENTITY.hydro, frac: s.hydro_power_w / (r.hydroCapacityW ?? 12e6) },
    { label: 'Floating solar', value: mw(s.solar_ac_w), color: ENTITY.solar, frac: s.solar_ac_w / (r.solarAcW ?? 8e6) },
    { label: 'Return pumps', value: mw(s.pump_power_w), color: ENTITY.pump, frac: s.pump_power_w / (r.pumpCapacityW ?? 10e6) },
    s.import_w > 0
      ? { label: 'Grid import', value: mw(s.import_w), color: ENTITY.import, frac: s.import_w / (r.importLimitW ?? 15e6) }
      : { label: 'Grid export', value: mw(s.export_w), color: ENTITY.export, frac: s.export_w / (r.exportLimitW ?? 25e6) },
  ];
  return (
    <Card icon={Gauge} title="System now" subtitle="Selected hour · bar = share of rated capacity / limit" bodyClassName="p-3 space-y-2.5">
      {rows.map(r => (
        <div key={r.label}>
          <div className="flex justify-between text-xs"><span className="text-ink-2">{r.label}</span><span className="font-semibold tabular-nums text-ink">{r.value}</span></div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-panel-3"><div className="h-full rounded-full" style={{ width: `${Math.min(100, Math.max(0, (r.frac ?? 0) * 100))}%`, background: r.color }} /></div>
        </div>
      ))}
      <div className="grid grid-cols-2 gap-2 border-t border-line pt-2.5 text-xs">
        <div><div className="text-ink-3">Upper</div><div className="font-semibold tabular-nums text-ink">{mcm(s.upper_storage_end_m3, 1)}</div></div>
        <div><div className="text-ink-3">Lower</div><div className="font-semibold tabular-nums text-ink">{mcm(s.lower_storage_end_m3)}</div></div>
        <div><div className="text-ink-3">Gross head</div><div className="font-semibold tabular-nums text-ink">{s.gross_head_m.toFixed(1)} m</div></div>
        <div className="flex items-end"><BatteryCharging size={13} className="mr-1 text-ink-3" /><span className="text-ink-3">{s.pump_flow_m3_s > 0 ? `${s.pump_flow_m3_s.toFixed(1)} m³/s uphill` : 'no recirculation'}</span></div>
      </div>
    </Card>
  );
}
