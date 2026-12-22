import { PhaseTabs } from '../components/PhaseTabs.tsx';
import { TimeChart } from '../components/Chart.tsx';
import { Card, Stat } from '../components/ui.tsx';
import { m3, mcm, mw, mwh, pct } from '../lib/format.ts';
import type { SupplyCategory } from '../lib/types.ts';
import { NeedsRun, useRunData } from './common.tsx';

export function Water() {
  return <PhaseTabs phase={4} title="Phase 4 · Water distribution and return pumping" monitoring={<NeedsRun><Monitoring /></NeedsRun>} />;
}

const CATEGORIES: [SupplyCategory, string, string][] = [['environment', 'Environmental flow (P0)', '#16a34a'], ['municipal', 'Municipal (P1)', '#2563eb'],
  ['industrial', 'Industrial (P2)', '#475569'], ['agricultural', 'Irrigation (P3)', '#a16207']];

function Monitoring() {
  const { run, series, current, step } = useRunData();
  if (!run || !series || !current) return null;
  const w = run.summary.water_m3 as Record<string, Record<string, number> | number>;
  const delivered = w.delivered as Record<string, number>;
  const shortfall = w.shortfall as Record<string, number>;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
        <Stat label="Lower storage" value={mcm(current.lower_storage_end_m3)} />
        <Stat label="Return pumps" value={mw(current.pump_power_w)} hint={`${current.pump_flow_m3_s.toFixed(2)} m³/s · ${current.pump_unit_status.join(' / ')}`} />
        <Stat label="Pumped this run" value={m3(run.kpis.pumped_from_lower_m3)} hint={`${mwh(run.kpis.return_pump_consumption_wh)} used`} />
        <Stat label="Raw withdrawal now" value={m3(current.supply_withdrawal_m3)} />
        <Stat label="Leakage (simulated truth, unmetered)" value={m3(current.supply.municipal.leakage_m3)} tone={current.supply.municipal.leakage_m3 > 0 ? 'bad' : 'default'} />
        <Stat label="Distribution pumping" value={mw(current.distribution_pumping_w)} />
      </div>
      <Card title="Supply by priority (selected hour and whole run)">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500"><tr><th>Category</th><th>Target (h)</th><th>Delivered (h)</th><th>Shortfall (h)</th><th>Run delivered</th><th>Run shortfall</th><th>Run fulfilment</th></tr></thead>
          <tbody className="tabular-nums">
            {CATEGORIES.map(([c, label, color]) => {
              const s = current.supply[c];
              const total = delivered[c] + shortfall[c];
              return (
                <tr key={c} className="border-t border-slate-100">
                  <td className="py-1"><i className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: color }} />{label}</td>
                  <td>{m3(s.target_delivery_m3)}</td><td>{m3(s.delivered_m3)}</td>
                  <td className={s.shortfall_m3 > 0 ? 'text-red-700' : ''}>{m3(s.shortfall_m3)}</td>
                  <td>{m3(delivered[c])}</td><td className={shortfall[c] > 0 ? 'text-red-700' : ''}>{m3(shortfall[c])}</td>
                  <td>{pct(total > 0 ? delivered[c] / total : 1)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-slate-500">Simplified mass balance (not WNTR/EPANET): no pressures or service tanks. Wastewater is treated and discharged downstream; reuse is disabled until quality evidence exists.</p>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Return pumping (lower → upper, arrives next hour)">
          <TimeChart labels={series.labels} step={step} yName="MW" y2Name="Lower MCM" series={[
            { name: 'Pump power', data: series.pumpMw, color: '#ea580c', area: true },
            { name: 'Lower storage', data: series.lowerMcm, color: '#0d9488', axis: 1 }]} />
        </Card>
        <Card title="Deliveries and losses (m³ per hour)">
          <TimeChart labels={series.labels} step={step} yName="m³/h" series={[
            ...CATEGORIES.map(([c, label, color]) => ({ name: label, data: series.supplyDeliveredM3(c), color, type: 'bar' as const, stack: 'd' })),
            { name: 'Leakage (simulated truth)', data: series.leakageM3, color: '#dc2626' }]} />
        </Card>
      </div>
    </div>
  );
}
