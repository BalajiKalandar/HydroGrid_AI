import { useMemo } from 'react';
import { ArrowLeftRight, CloudRain, Database, Scale, Waves } from 'lucide-react';
import { useAssets } from '../api.ts';
import { PhaseWorkspace } from '../components/PhaseStage.tsx';
import { IndicatorChips, LevelStorage, ReservoirSection, WaterBalance, hydroIndicators, reservoirStates } from '../components/PhaseViz.tsx';
import { TwinCard } from '../components/twins/TwinCard.tsx';
import { PhaseTabs } from '../components/PhaseTabs.tsx';
import { TimeChart } from '../components/Chart.tsx';
import { Card, Stat } from '../components/ui.tsx';
import { ENTITY, STATUS } from '../lib/palette.ts';
import { m3, mcm } from '../lib/format.ts';
import { NeedsRun, RunBadges, useRunData } from './common.tsx';

export function Watershed() {
  return <PhaseTabs phase={1} title="Phase 1 · Watershed and reservoirs" badges={<RunBadges />} monitoring={<NeedsRun><Monitoring /></NeedsRun>} />;
}

function Monitoring() {
  const { series, steps, current, step } = useRunData();
  const assets = useAssets();
  const capacities = useMemo(() => {
    const cap = (slot: string) => Number(assets.data?.features.find(f => f.properties.asset_code.endsWith(slot))?.properties.design_parameters.capacity_m3 ?? 0) || undefined;
    return { upper: cap('P1-RES001'), lower: cap('P1-RES002') };
  }, [assets.data]);
  if (!series || !current || !steps) return null;
  const spill = current.upper_spill_m3 + current.lower_spill_m3;
  return <PhaseWorkspace phase={1} step={current} analytical={
    <div className="space-y-4">
      <IndicatorChips items={hydroIndicators(current, capacities.upper)} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat accent={ENTITY.upper} label="Upper storage" value={mcm(current.upper_storage_end_m3)} hint={`level ${current.upper_level_end_m.toFixed(2)} m`} />
        <Stat accent={ENTITY.lower} label="Lower storage" value={mcm(current.lower_storage_end_m3)} hint={`level ${current.lower_level_end_m.toFixed(2)} m`} />
        <Stat label="Gross head" value={`${current.gross_head_m.toFixed(2)} m`} hint="upper − lower level" />
        <Stat accent={ENTITY.inflow} label="Natural inflow" value={m3(current.natural_inflow_m3)} hint="this hour" />
        <Stat label="Rainfall" value={`${current.rainfall_mm.toFixed(2)} mm`} hint="catchment, this hour" />
        <Stat label="Spill upper / lower" value={m3(current.upper_spill_m3)} hint={`lower overflow ${m3(current.lower_spill_m3)}`} tone={spill > 0 ? 'warn' : 'good'} />
      </div>
      <div className="grid gap-4 xl:grid-cols-[1.25fr_1fr]">
        <Card icon={Waves} title="Reservoir cross-section" subtitle="Schematic basins; water surface, level and storage from the engine at the selected hour; dashed lines = run range">
          <ReservoirSection states={reservoirStates(steps, current, capacities)} />
        </Card>
        <Card icon={Database} title="Elevation–storage" subtitle="Level/storage pairs the engine reported in this run (its approved stage–storage relationship)">
          <LevelStorage steps={steps} step={step} />
        </Card>
      </div>
      <Card icon={Scale} title="Water balance at selected hour" subtitle="Engine ledger terms per reservoir; arrivals lag one hour (turbine release and return pumping)">
        <WaterBalance current={current} />
      </Card>
      <TwinCard kinds={['hydro']} step={current} subtitle="Dam, intake, penstock and spillway with both reservoir levels" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={Database} title="Reservoir storage" subtitle="End of hour; upper thresholds 90 MCM controlled release, 20 MCM conservation">
          <TimeChart labels={series.labels} step={step} yName="Upper MCM" y2Name="Lower MCM"
            thresholds={[{ value: 90, label: 'controlled release 90', color: STATUS.crit }, { value: 20, label: 'conserve 20', color: STATUS.warn }]}
            series={[{ name: 'Upper', data: series.upperMcm, color: ENTITY.upper }, { name: 'Lower', data: series.lowerMcm, color: ENTITY.lower, axis: 1 }]} />
        </Card>
        <Card icon={CloudRain} title="Catchment inflow and rainfall" subtitle="M1 synthetic forcing">
          <TimeChart labels={series.labels} step={step} yName="Inflow m³/h" y2Name="Rain mm/h" series={[
            { name: 'Natural inflow', data: series.naturalInflowM3, color: ENTITY.inflow, area: true },
            { name: 'Rainfall', data: series.rainfallMm, color: ENTITY.rainfall, type: 'bar', axis: 1 }]} />
        </Card>
        <Card icon={ArrowLeftRight} title="Inter-reservoir transfers" subtitle="m³ per hour; turbine release and return pumping arrive at the next timestep" className="lg:col-span-2">
          <TimeChart labels={series.labels} step={step} yName="m³/h" series={[
            { name: 'Turbine release (to lower next hour)', data: series.turbineReleaseM3, color: ENTITY.hydro },
            { name: 'Return pumping (to upper next hour)', data: series.pumpWithdrawalM3, color: ENTITY.pump },
            { name: 'Upper spill', data: series.upperSpillM3, color: ENTITY.spill, dashed: true },
            { name: 'Lower overflow downstream', data: series.lowerSpillM3, color: ENTITY.overflow, dashed: true }]} />
        </Card>
      </div>
    </div>} />;
}
