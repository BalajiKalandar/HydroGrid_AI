import { Container, Droplet, Gauge, Table, Zap } from 'lucide-react';
import { TwinCard } from '../components/twins/TwinCard.tsx';
import { HydraulicVerification } from '../components/HydraulicVerification.tsx';
import { PhaseTabs } from '../components/PhaseTabs.tsx';
import { PhaseWorkspace } from '../components/PhaseStage.tsx';
import { WaterEnergyLink } from '../components/PhaseViz.tsx';
import { Cable } from 'lucide-react';
import { TimeChart } from '../components/Chart.tsx';
import { Card, Stat, TABLE } from '../components/ui.tsx';
import { ENTITY } from '../lib/palette.ts';
import { m3, mcm, mw, mwh, pct } from '../lib/format.ts';
import type { SupplyCategory } from '../lib/types.ts';
import { NeedsRun, RunBadges, useRunData } from './common.tsx';

export function Water() {
  return <PhaseTabs phase={4} title="Phase 4 · Water distribution and return pumping" badges={<RunBadges />} monitoring={<NeedsRun><Monitoring /></NeedsRun>} />;
}

// Validated stacking order (environment → municipal → irrigation → industrial).
const CATEGORIES: [SupplyCategory, string, string][] = [['environment', 'Environmental flow (P0)', ENTITY.environment], ['municipal', 'Municipal (P1)', ENTITY.municipal],
  ['agricultural', 'Irrigation (P3)', ENTITY.agricultural], ['industrial', 'Industrial (P2)', ENTITY.industrial]];
const PRIORITY_ORDER: SupplyCategory[] = ['environment', 'municipal', 'industrial', 'agricultural'];

function Monitoring() {
  const { run, steps, series, current, step } = useRunData();
  if (!run || !steps || !series || !current) return null;
  const w = run.summary.water_m3 as Record<string, Record<string, number> | number>;
  const delivered = w.delivered as Record<string, number>;
  const shortfall = w.shortfall as Record<string, number>;
  // DR-001 runs report pumping per system (water distribution vs irrigation); older runs only carry the total.
  const split = current.water_distribution_pumping_w !== undefined && current.irrigation_pumping_w !== undefined;
  return <PhaseWorkspace phase={4} step={current} analytical={
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat accent={ENTITY.lower} label="Lower storage" value={mcm(current.lower_storage_end_m3)} />
        <Stat accent={ENTITY.pump} label="Return pumps" value={mw(current.pump_power_w)} hint={`${current.pump_flow_m3_s.toFixed(2)} m³/s · ${current.pump_unit_status.join(' / ')}`} />
        <Stat label="Pumped this run" value={m3(run.kpis.pumped_from_lower_m3)} hint={`${mwh(run.kpis.return_pump_consumption_wh)} used`} />
        <Stat label="Raw withdrawal now" value={m3(current.supply_withdrawal_m3)} />
        <Stat label="Leakage (simulated truth)" value={m3(current.supply.municipal.leakage_m3)} hint="unmetered; not visible to detectors" tone={current.supply.municipal.leakage_m3 > 0 ? 'bad' : 'default'} />
        <Stat label="Distribution pumping" value={mw(current.distribution_pumping_w)}
          hint={split ? `water ${mw(current.water_distribution_pumping_w ?? 0)} · irrigation ${mw(current.irrigation_pumping_w ?? 0)} · dynamic lift` : 'run before DR-001: fixed surrogate lift'} />
      </div>
      <Card icon={Cable} title="Water–energy dependency" subtitle="Pumping power needed vs served per category and per-zone pumping stages at the selected hour">
        <WaterEnergyLink current={current} />
      </Card>
      <TwinCard kinds={['pumping']} step={current} />
      <Card icon={Table} title="Supply by priority" subtitle="Selected hour and whole run">
        <table className={TABLE}>
          <thead><tr><th>Category</th><th>Target (h)</th><th>Delivered (h)</th><th>Shortfall (h)</th><th>Run delivered</th><th>Run shortfall</th><th>Run fulfilment</th></tr></thead>
          <tbody className="tabular-nums text-ink-2">
            {PRIORITY_ORDER.map(c => {
              const [, label, color] = CATEGORIES.find(x => x[0] === c)!;
              const s = current.supply[c];
              const total = delivered[c] + shortfall[c];
              const fulfil = total > 0 ? delivered[c] / total : 1;
              return (
                <tr key={c}>
                  <td className="text-ink"><i className="mr-2 inline-block h-2 w-2 rounded-sm" style={{ background: color }} />{label}</td>
                  <td>{m3(s.target_delivery_m3)}</td><td>{m3(s.delivered_m3)}</td>
                  <td className={s.shortfall_m3 > 0 ? 'font-semibold text-red-300' : ''}>{m3(s.shortfall_m3)}</td>
                  <td>{m3(delivered[c])}</td><td className={shortfall[c] > 0 ? 'font-semibold text-red-300' : ''}>{m3(shortfall[c])}</td>
                  <td>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-panel-3"><div className="h-full rounded-full" style={{ width: `${fulfil * 100}%`, background: fulfil < 1 ? '#f18a59' : '#22c55e' }} /></div>
                      {pct(fulfil)}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-3 text-xs text-ink-3">Supply ledger: simplified mass balance (no pressures or tank dynamics); runs with hydraulic verification add a WNTR pressure check below, without changing these numbers. Wastewater is treated and discharged downstream; reuse is disabled until quality evidence exists.</p>
      </Card>
      <HydraulicVerification run={run} steps={steps} current={current} step={step} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={Gauge} title="Return pumping" subtitle="Lower → upper, arrives next hour">
          <TimeChart labels={series.labels} step={step} yName="Pump MW" y2Name="Lower MCM" series={[
            { name: 'Pump power', data: series.pumpMw, color: ENTITY.pump, area: true },
            { name: 'Lower storage', data: series.lowerMcm, color: ENTITY.lower, axis: 1 }]} />
        </Card>
        <Card icon={Droplet} title="Deliveries and losses" subtitle="m³ per hour; leakage is simulated truth">
          <TimeChart labels={series.labels} step={step} yName="m³/h" series={[
            ...CATEGORIES.map(([c, label, color]) => ({ name: label, data: series.supplyDeliveredM3(c), color, type: 'bar' as const, stack: 'd' })),
            { name: 'Leakage (simulated truth)', data: series.leakageM3, color: ENTITY.leakage, dashed: true }]} />
        </Card>
        <ServiceTanks steps={steps as unknown as { service_storage?: Record<string, TankHour> }[]} step={step} labels={series.labels} />
        <Card icon={Zap} title="Distribution pumping power" subtitle={split ? 'MW from dynamic lift; plant-side 11 kV load' : 'MW; run predates the water / irrigation split'}>
          <TimeChart labels={series.labels} step={step} yName="MW" series={split ? [
            { name: 'Water distribution', data: series.waterDistributionPumpingMw, color: ENTITY.municipal, area: true, stack: 'p' },
            { name: 'Irrigation', data: series.irrigationPumpingMw, color: ENTITY.agricultural, area: true, stack: 'p' }] : [
            { name: 'Distribution pumping', data: series.distributionPumpingMw, color: ENTITY.municipal, area: true }]} />
        </Card>
      </div>
    </div>} />;
}

type TankHour = { start_m3: number; end_m3: number; release_m3: number; refill_m3: number; capacity_m3: number; reserve_m3: number };

/** DR-002 service-tank storage (provisional): level, gravity release during pumping-power shortfalls, refill. */
function ServiceTanks({ steps, step, labels }: { steps: { service_storage?: Record<string, TankHour> }[]; step: number; labels: string[] }) {
  const now = steps[Math.min(step, steps.length - 1)]?.service_storage;
  if (!now) return <Card icon={Container} title="Service tanks"><p className="text-sm text-ink-3">This run predates DR-002: service-tank storage was not simulated. Re-run it to see tank levels.</p></Card>;
  const level = (svc: string) => steps.map(s => s.service_storage?.[svc]?.end_m3 ?? 0);
  const hint = (svc: string) => { const t = now[svc]; return `${m3(t.end_m3)} of ${m3(t.capacity_m3)}${t.release_m3 > 0 ? ` · releasing ${m3(t.release_m3)}` : t.refill_m3 > 0 ? ` · refilling ${m3(t.refill_m3)}` : ''}`; };
  return (
    <Card icon={Container} title="Service tanks (DR-002, provisional)" subtitle={`Municipal ${hint('municipal')} · industrial ${hint('industrial')}`}>
      <TimeChart labels={labels} step={step} yName="m³" series={[
        { name: 'Municipal (SRV001–004)', data: level('municipal'), color: ENTITY.municipal },
        { name: 'Industrial (SRV005)', data: level('industrial'), color: ENTITY.industrial }]}
        thresholds={[{ value: now.municipal.reserve_m3, label: 'municipal reserve', color: ENTITY.municipal },
          { value: now.industrial.reserve_m3, label: 'industrial reserve', color: ENTITY.industrial }]} />
      <p className="mt-1 text-xs text-ink-3">Tanks bridge pumping-power shortfalls by gravity down to a 20 % reserve and refill with leftover pumping power. Aggregate per service; levels, reserve and refill rule are provisional assumptions.</p>
    </Card>
  );
}
