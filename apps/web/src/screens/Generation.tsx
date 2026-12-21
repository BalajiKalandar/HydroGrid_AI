import { PhaseTabs } from '../components/PhaseTabs.tsx';
import { TimeChart } from '../components/Chart.tsx';
import { Badge, Card, Stat } from '../components/ui.tsx';
import { mw, mwh, pct } from '../lib/format.ts';
import { NeedsRun, useRunData } from './common.tsx';

export function Generation() {
  return <PhaseTabs phase={2} title="Phase 2 · Hydro and floating solar" monitoring={<NeedsRun><Monitoring /></NeedsRun>} />;
}

function Monitoring() {
  const { run, series, current, step } = useRunData();
  if (!run || !series || !current) return null;
  const e = run.summary.energy_wh as Record<string, number>;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
        <Stat label="Hydro now" value={mw(current.hydro_power_w)} hint={`${current.hydro_flow_m3_s.toFixed(1)} m³/s`} />
        <Stat label="Net head" value={current.hydro_net_head_m ? `${current.hydro_net_head_m.toFixed(2)} m` : '—'} hint={`gross ${current.gross_head_m.toFixed(2)} m`} />
        <Stat label="Solar AC now" value={mw(current.solar_ac_w)} hint={`clipped ${mw(current.solar_clipped_w)}`} />
        <Stat label="Cell temperature" value={`${current.solar_cell_temperature_c.toFixed(1)} °C`} hint={`POA ${current.poa_w_m2.toFixed(0)} W/m²`} />
        <Stat label="Recycled water share" value={pct(current.recycled_share)} hint="proportional mixing model" />
        <Stat label="Hydro run total" value={mwh(e.hydro_generation)} hint={`recycled ${mwh(e.hydro_recycled)}`} />
      </div>
      <Card title="Unit status at selected hour">
        <div className="flex flex-wrap gap-2 text-sm">
          {current.hydro_unit_status.map((s, i) => <Badge key={i} tone={s === 'running' ? 'green' : s === 'faulted' ? 'red' : 'slate'}>Unit {i + 1}: {s} · {mw(current.hydro_unit_power_w[i])}</Badge>)}
          <Badge tone={current.solar_ac_w > 0 ? 'green' : 'slate'}>FPV 10 blocks · {mw(current.solar_ac_w)}</Badge>
        </div>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Generation by unit">
          <TimeChart labels={series.labels} step={step} yName="MW" series={[
            { name: 'Hydro unit 1', data: series.hydroUnitMw[0], color: '#1d4ed8', type: 'bar', stack: 'g' },
            { name: 'Hydro unit 2', data: series.hydroUnitMw[1], color: '#60a5fa', type: 'bar', stack: 'g' },
            { name: 'Solar AC', data: series.solarMw, color: '#f59e0b', type: 'bar', stack: 'g' },
            { name: 'Solar clipped', data: series.solarClippedMw, color: '#fcd34d', dashed: true }]} />
        </Card>
        <Card title="Head (turbine envelope 30–80 m net)">
          <TimeChart labels={series.labels} step={step} yName="m" thresholds={[{ value: 30, label: 'min net head', color: '#dc2626' }]} series={[
            { name: 'Gross head', data: series.grossHeadM, color: '#475569' },
            { name: 'Net head (running)', data: series.netHeadM, color: '#2563eb' }]} />
        </Card>
      </div>
    </div>
  );
}
