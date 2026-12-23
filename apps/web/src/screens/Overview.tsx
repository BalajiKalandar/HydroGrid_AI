import { Suspense, lazy, useMemo } from 'react';
import { Activity, AlertOctagon, BatteryCharging, Database, Gauge } from 'lucide-react';
import { useAnomalies, useAssets, usePlantRatings } from '../api.ts';
import { activeAt, CATEGORY_LABEL } from '../lib/health.ts';
import { useApp } from '../store.ts';
import { AssetPanel } from '../components/AssetPanel.tsx';
import { TimeChart } from '../components/Chart.tsx';
import { Card, Empty, PageHeader, Stat, Status } from '../components/ui.tsx';
import { ENTITY } from '../lib/palette.ts';
import { mcm, mw, mwh, pct, signedMwh, m3 } from '../lib/format.ts';
import type { Step } from '../lib/types.ts';
import { RunBadges, useRunData } from './common.tsx';

// Cesium (≈4 MB) is its own chunk: KPIs and charts render while the map loads. The download starts as soon as this
// screen's module loads, in parallel with the asset registry request, instead of after it.
const loadMap = import('../components/GisMap.tsx');
const GisMap = lazy(() => loadMap.then(m => ({ default: m.GisMap })));

export function Overview() {
  const assets = useAssets();
  const { assetId, setAsset } = useApp();
  const { run, series, current, step } = useRunData();
  const anomalies = useAnomalies(run?.simulation_run_id);
  const alarms = useMemo(() => activeAt(anomalies.data ?? [], step), [anomalies.data, step]);
  const k = run?.kpis;
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="System" title="Integrated overview"><RunBadges /></PageHeader>
      {k && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-8">
          <Stat accent={k.net_export_wh >= 0 ? ENTITY.export : ENTITY.import} label="Net grid exchange" value={signedMwh(k.net_export_wh)} hint="run total · + export / − import" />
          <Stat accent={ENTITY.hydro} label="Hydro generation" value={mwh(k.hydro_generation_wh)} hint="run total" />
          <Stat accent={ENTITY.solar} label="Solar generation" value={mwh(k.solar_generation_wh)} hint="run total" />
          <Stat accent={ENTITY.pump} label="Return pumping" value={mwh(k.return_pump_consumption_wh)} hint={`recoverable ≈ ${mwh(k.recoverable_from_pumped_water_wh)}`} />
          <Stat label="Water pumped up" value={m3(k.pumped_from_lower_m3)} hint="lower → upper" />
          <Stat accent={ENTITY.upper} label="Upper final" value={mcm(k.upper_final_m3, 1)} hint={`lower ${mcm(k.lower_final_m3)}`} />
          <Stat label="Electricity served" value={pct(k.electrical_demand_fulfilment)} tone={k.unserved_electricity_wh > 0.5 ? 'bad' : 'good'} hint={k.unserved_electricity_wh > 0.5 ? `${mwh(k.unserved_electricity_wh)} unserved` : 'no unserved load'} />
          <Stat label="Water demand met" value={pct(k.water_demand_fulfilment)} tone={k.water_shortfall_m3 > 0 ? 'bad' : 'good'} hint={k.water_shortfall_m3 > 0 ? `${m3(k.water_shortfall_m3)} short` : 'all priorities served'} />
        </div>
      )}
      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        {assets.data ? (
          <Suspense fallback={<div className="grid h-[600px] place-items-center rounded-lg border border-line bg-[#070b11] text-xs text-ink-3" role="status">Loading map…</div>}>
            <GisMap features={assets.data.features} step={current} selectedId={assetId} onSelect={setAsset} alarms={alarms} />
          </Suspense>)
          : <Empty>{assets.isError ? 'Asset registry unavailable — is the API running?' : 'Loading registry…'}</Empty>}
        <div className="space-y-4">
          {current && <SystemNow s={current} />}
          <Card icon={AlertOctagon} title="Active detector alarms" bodyClassName="p-3">
            {alarms.length ? (
              <ul className="space-y-1.5">{alarms.map(a => (
                <li key={a.anomaly_id} className="rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-xs">
                  <Status kind="alarm" pulse>{a.severity}</Status>
                  <div className="mt-0.5 text-ink">{CATEGORY_LABEL[a.category]}</div>
                  <div className="font-mono text-[11px] text-ink-3">{a.asset_code}</div>
                </li>
              ))}</ul>
            ) : <div className="flex items-center gap-2 text-xs text-ink-3"><Status kind="ok">No active alarm this hour</Status></div>}
          </Card>
          <AssetPanel step={current} />
        </div>
      </div>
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
      {run && <p className="text-xs leading-relaxed text-ink-3">Limitations: {run.limitations.join(' ')}</p>}
    </div>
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
