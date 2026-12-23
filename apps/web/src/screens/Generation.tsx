import { usePlantRatings } from '../api.ts';
import { Gauge, Sun, Waves, Zap } from 'lucide-react';
import { lazy, Suspense } from 'react';
import { TwinCard } from '../components/twins/TwinCard.tsx';
import { PhaseTabs } from '../components/PhaseTabs.tsx';
import { PhaseWorkspace } from '../components/PhaseStage.tsx';
import { GenerationMix, GenerationPath } from '../components/PhaseViz.tsx';
import { Workflow, PieChart } from 'lucide-react';
import { TimeChart } from '../components/Chart.tsx';
import { Card, Skeleton, Stat, Status, type StatusKind } from '../components/ui.tsx';
import { ENTITY, STATUS } from '../lib/palette.ts';
import { mw, mwh, pct } from '../lib/format.ts';
import { NeedsRun, RunBadges, useRunData } from './common.tsx';

const HydroFlow = lazy(() => import('../components/hydroflow/HydroFlow.tsx').then(m => ({ default: m.HydroFlow })));
const HYDROFLOW_TAB = { id: 'HydroFlow', icon: Waves, render: () => <Suspense fallback={<Skeleton className="h-64" />}><HydroFlow /></Suspense> };

export function Generation() {
  return <PhaseTabs phase={2} title="Phase 2 · Hydro and floating solar" badges={<RunBadges />} monitoring={<NeedsRun><Monitoring /></NeedsRun>} extra={[HYDROFLOW_TAB]} />;
}

const unitKind = (s: string): StatusKind => (s === 'running' ? 'ok' : s === 'faulted' ? 'alarm' : 'off');

function Monitoring() {
  const { run, steps, series, current, step } = useRunData();
  const ratings = usePlantRatings();
  if (!run || !steps || !series || !current) return null;
  const e = run.summary.energy_wh as Record<string, number>;
  return <PhaseWorkspace phase={2} step={current} analytical={
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat accent={ENTITY.hydro} label="Hydro now" value={mw(current.hydro_power_w)} hint={`${current.hydro_flow_m3_s.toFixed(1)} m³/s turbine flow`} />
        <Stat label="Net head" value={current.hydro_net_head_m ? `${current.hydro_net_head_m.toFixed(2)} m` : '—'} hint={`gross ${current.gross_head_m.toFixed(2)} m`} />
        <Stat accent={ENTITY.solar} label="Solar AC now" value={mw(current.solar_ac_w)} hint={`clipped ${mw(current.solar_clipped_w)}`} />
        <Stat label="Cell temperature" value={`${current.solar_cell_temperature_c.toFixed(1)} °C`} hint={`POA ${current.poa_w_m2.toFixed(0)} W/m²`} />
        <Stat label="Recycled water share" value={pct(current.recycled_share)} hint="proportional mixing model" />
        <Stat label="Hydro run total" value={mwh(e.hydro_generation)} hint={`recycled ${mwh(e.hydro_recycled)}`} />
      </div>
      <Card icon={Gauge} title="Unit status at selected hour">
        <div className="grid gap-3 sm:grid-cols-3">
          {current.hydro_unit_status.map((s, i) => (
            <div key={i} className="rounded-md border border-line bg-panel-2 px-3 py-2">
              <div className="flex items-center justify-between"><span className="text-[13px] font-medium text-ink">Hydro unit {i + 1}{ratings.turbineRatingW(`HG001-P2-TRB${String(i + 1).padStart(3, '0')}`) ? ` · ${mw(ratings.turbineRatingW(`HG001-P2-TRB${String(i + 1).padStart(3, '0')}`)!)}` : ''}</span><Status kind={unitKind(s)}>{s}</Status></div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-ink">{mw(current.hydro_unit_power_w[i])}</div>
              <div className="text-xs text-ink-3">{(current.hydro_unit_flow_m3_s[i] ?? 0).toFixed(2)} m³/s</div>
            </div>
          ))}
          <div className="rounded-md border border-line bg-panel-2 px-3 py-2">
            <div className="flex items-center justify-between"><span className="text-[13px] font-medium text-ink">Floating PV{ratings.solarBlocks ? ` · ${ratings.solarBlocks} blocks` : ''}</span><Status kind={current.solar_ac_w > 0 ? 'ok' : 'off'}>{current.solar_ac_w > 0 ? 'generating' : 'no output'}</Status></div>
            <div className="mt-1 text-lg font-semibold tabular-nums text-ink">{mw(current.solar_ac_w)}</div>
            <div className="text-xs text-ink-3">DC {mw(current.solar_dc_w)} · clipped {mw(current.solar_clipped_w)}</div>
          </div>
        </div>
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card icon={Workflow} title="Generation path" subtitle="Water and sunlight to the plant bus at the selected hour; links animate only while the engine reports output">
          <GenerationPath current={current} />
        </Card>
        <Card icon={PieChart} title="Hydro vs solar contribution" subtitle="Delivered, curtailed and inverter-clipped energy (engine dispatch)">
          <GenerationMix steps={steps} current={current} />
        </Card>
      </div>
      <TwinCard kinds={['hydro', 'solar']} step={current} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={Zap} title="Generation by unit" subtitle="Stacked MW; solar clipping dashed">
          <TimeChart labels={series.labels} step={step} yName="MW" series={[
            { name: 'Hydro unit 1', data: series.hydroUnitMw[0], color: ENTITY.hydro, type: 'bar', stack: 'g' },
            { name: 'Hydro unit 2', data: series.hydroUnitMw[1], color: ENTITY.hydroUnit2, type: 'bar', stack: 'g' },
            { name: 'Solar AC', data: series.solarMw, color: ENTITY.solar, type: 'bar', stack: 'g' },
            { name: 'Solar clipped', data: series.solarClippedMw, color: ENTITY.solarClipped, dashed: true }]} />
        </Card>
        <Card icon={Sun} title="Head" subtitle="Turbine envelope 30–80 m net">
          <TimeChart labels={series.labels} step={step} yName="m" thresholds={[{ value: 30, label: 'min net head', color: STATUS.crit }]} series={[
            { name: 'Gross head', data: series.grossHeadM, color: ENTITY.grossHead },
            { name: 'Net head (running)', data: series.netHeadM, color: ENTITY.netHead }]} />
        </Card>
      </div>
    </div>} />;
}
