import { PhaseTabs } from '../components/PhaseTabs.tsx';
import { TimeChart } from '../components/Chart.tsx';
import { Card, Stat } from '../components/ui.tsx';
import { m3, mcm } from '../lib/format.ts';
import { NeedsRun, useRunData } from './common.tsx';

export function Watershed() {
  return <PhaseTabs phase={1} title="Phase 1 · Watershed and reservoirs" monitoring={<NeedsRun><Monitoring /></NeedsRun>} />;
}

function Monitoring() {
  const { series, current, step } = useRunData();
  if (!series || !current) return null;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
        <Stat label="Upper storage" value={mcm(current.upper_storage_end_m3)} hint={`${current.upper_level_end_m.toFixed(2)} m`} />
        <Stat label="Lower storage" value={mcm(current.lower_storage_end_m3)} hint={`${current.lower_level_end_m.toFixed(2)} m`} />
        <Stat label="Gross head" value={`${current.gross_head_m.toFixed(2)} m`} />
        <Stat label="Natural inflow" value={m3(current.natural_inflow_m3)} hint="this hour" />
        <Stat label="Rainfall" value={`${current.rainfall_mm.toFixed(2)} mm`} />
        <Stat label="Spill (upper / lower)" value={m3(current.upper_spill_m3)} hint={m3(current.lower_spill_m3)} tone={current.upper_spill_m3 + current.lower_spill_m3 > 0 ? 'warn' : 'default'} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Storage with operating thresholds">
          <TimeChart labels={series.labels} step={step} yName="Upper MCM" y2Name="Lower MCM"
            thresholds={[{ value: 90, label: 'controlled release 90', color: '#dc2626' }, { value: 20, label: 'conserve 20', color: '#d97706' }]}
            series={[{ name: 'Upper', data: series.upperMcm, color: '#1d4ed8' }, { name: 'Lower', data: series.lowerMcm, color: '#0d9488', axis: 1 }]} />
        </Card>
        <Card title="Catchment inflow and rainfall (M1 synthetic forcing)">
          <TimeChart labels={series.labels} step={step} yName="m³/h" y2Name="mm/h" series={[
            { name: 'Natural inflow', data: series.naturalInflowM3, color: '#2563eb', area: true },
            { name: 'Rainfall', data: series.rainfallMm, color: '#64748b', type: 'bar', axis: 1 }]} />
        </Card>
        <Card title="Inter-reservoir transfers (m³ per hour)" className="lg:col-span-2">
          <TimeChart labels={series.labels} step={step} yName="m³/h" series={[
            { name: 'Turbine release (to lower next hour)', data: series.turbineReleaseM3, color: '#06b6d4' },
            { name: 'Return pumping (to upper next hour)', data: series.pumpWithdrawalM3, color: '#ea580c' },
            { name: 'Upper spill', data: series.upperSpillM3, color: '#dc2626', dashed: true },
            { name: 'Lower overflow downstream', data: series.lowerSpillM3, color: '#7f1d1d', dashed: true }]} />
        </Card>
      </div>
    </div>
  );
}
