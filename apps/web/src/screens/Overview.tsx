import { useMemo } from 'react';
import { useAnomalies, useAssets } from '../api.ts';
import { activeAt } from '../lib/health.ts';
import { useApp } from '../store.ts';
import { GisMap } from '../components/GisMap.tsx';
import { AssetPanel } from '../components/AssetPanel.tsx';
import { TimeChart } from '../components/Chart.tsx';
import { Badge, Card, Empty, Stat } from '../components/ui.tsx';
import { mcm, mwh, MODE_LABEL, pct, signedMwh, m3 } from '../lib/format.ts';
import { useRunData } from './common.tsx';

export function Overview() {
  const assets = useAssets();
  const { assetId, setAsset } = useApp();
  const { run, series, current, step } = useRunData();
  const anomalies = useAnomalies(run?.simulation_run_id);
  const alarms = useMemo(() => activeAt(anomalies.data ?? [], step), [anomalies.data, step]);
  const k = run?.kpis;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold text-slate-800">Integrated overview</h2>
        {run && <div className="flex gap-1"><Badge tone="blue">{run.scenario_id} · {run.scenario_name}</Badge><Badge>{MODE_LABEL[run.dispatch_mode]}</Badge><Badge tone="amber">calculated · synthetic</Badge></div>}
      </div>
      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        {assets.data ? <GisMap features={assets.data.features} step={current} selectedId={assetId} onSelect={setAsset} alarms={alarms} />
          : <Empty>{assets.isError ? 'Asset registry unavailable — is the API running?' : 'Loading registry…'}</Empty>}
        <AssetPanel step={current} />
      </div>
      {k && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
          <Stat label="Net grid exchange" value={signedMwh(k.net_export_wh)} hint="+ export / − import" tone={k.net_export_wh >= 0 ? 'good' : 'warn'} />
          <Stat label="Hydro generation" value={mwh(k.hydro_generation_wh)} />
          <Stat label="Solar generation" value={mwh(k.solar_generation_wh)} />
          <Stat label="Return pumping" value={mwh(k.return_pump_consumption_wh)} hint={`recoverable ≈ ${mwh(k.recoverable_from_pumped_water_wh)}`} />
          <Stat label="Water pumped up" value={m3(k.pumped_from_lower_m3)} />
          <Stat label="Upper / lower final" value={`${mcm(k.upper_final_m3, 1)}`} hint={mcm(k.lower_final_m3)} />
          <Stat label="Electricity served" value={pct(k.electrical_demand_fulfilment)} tone={k.unserved_electricity_wh > 0.5 ? 'bad' : 'good'} hint={k.unserved_electricity_wh > 0.5 ? `${mwh(k.unserved_electricity_wh)} unserved` : undefined} />
          <Stat label="Water demand met" value={pct(k.water_demand_fulfilment)} tone={k.water_shortfall_m3 > 0 ? 'bad' : 'good'} />
        </div>
      )}
      {series && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Reservoir storage (end of hour)">
            <TimeChart labels={series.labels} step={step} yName="Upper MCM" y2Name="Lower MCM" series={[
              { name: 'Upper', data: series.upperMcm, color: '#1d4ed8' }, { name: 'Lower', data: series.lowerMcm, color: '#0d9488', axis: 1 }]} />
          </Card>
          <Card title="Power balance">
            <TimeChart labels={series.labels} step={step} yName="MW" series={[
              { name: 'Hydro', data: series.hydroMw, color: '#2563eb', type: 'bar', stack: 'gen' },
              { name: 'Solar', data: series.solarMw, color: '#f59e0b', type: 'bar', stack: 'gen' },
              { name: 'Import', data: series.importMw, color: '#94a3b8', type: 'bar', stack: 'gen' },
              { name: 'Return pumps', data: series.pumpMw, color: '#ea580c' },
              { name: 'Export', data: series.exportMw, color: '#059669' }]} />
          </Card>
        </div>
      )}
      {run && <p className="text-xs text-slate-500">Limitations: {run.limitations.join(' ')}</p>}
    </div>
  );
}
