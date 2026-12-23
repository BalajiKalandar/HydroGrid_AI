import { usePlantRatings } from '../api.ts';
import { Activity, Cable, PlugZap } from 'lucide-react';
import { AcVerification } from '../components/AcVerification.tsx';
import { TwinCard } from '../components/twins/TwinCard.tsx';
import { PhaseTabs } from '../components/PhaseTabs.tsx';
import { PhaseWorkspace } from '../components/PhaseStage.tsx';
import { LoadingGauge, PowerFlow } from '../components/PhaseViz.tsx';
import { GitFork } from 'lucide-react';
import { TimeChart } from '../components/Chart.tsx';
import { SingleLine } from '../components/SingleLine.tsx';
import { Card, Stat } from '../components/ui.tsx';
import { ENTITY, LOAD_GROUPS, STATUS } from '../lib/palette.ts';
import { mw, pct } from '../lib/format.ts';
import { NeedsRun, RunBadges, useRunData } from './common.tsx';

export function Electrical() {
  return <PhaseTabs phase={3} title="Phase 3 · Electrical network (single-line)" badges={<RunBadges />} monitoring={<NeedsRun><Monitoring /></NeedsRun>} />;
}

function Monitoring() {
  const { run, steps, series, current, step } = useRunData();
  const ratings = usePlantRatings();
  if (!run || !steps || !series || !current) return null;
  const unserved = Object.values(current.load_unserved_w).reduce((a, b) => a + b, 0);
  const dist = current.distribution_transformer_loading_fraction;
  return <PhaseWorkspace phase={3} step={current} analytical={
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat accent={ENTITY.import} label={ratings.importLimitW ? `Import · limit ${mw(ratings.importLimitW)}` : 'Import'} value={mw(current.import_w)} tone={ratings.importLimitW && current.import_w >= ratings.importLimitW - 1 ? 'warn' : 'default'} />
        <Stat accent={ENTITY.export} label={ratings.exportLimitW ? `Export · limit ${mw(ratings.exportLimitW)}` : 'Export'} value={mw(current.export_w)} tone={ratings.exportLimitW && current.export_w >= ratings.exportLimitW - 1 ? 'warn' : 'default'} />
        <Stat label="Losses" value={mw(current.losses_w)} hint="2% surrogate" />
        <Stat label="Unserved load" value={mw(unserved)} tone={unserved > 0 ? 'bad' : 'good'} />
        <Stat label="Main TRF loading" value={pct(current.main_transformer_loading_fraction)} tone={current.main_transformer_loading_fraction >= 1 ? 'bad' : current.main_transformer_loading_fraction >= 0.8 ? 'warn' : 'default'} />
        <Stat label="Distribution loading" value={pct(dist)} tone={dist >= 1 ? 'bad' : dist >= 0.8 ? 'warn' : 'default'} hint={`${current.distribution_transformers_available}/2 units in service`} />
      </div>
      <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <Card icon={GitFork} title="Active power flow" subtitle="Sources → plant bus → loads, export and losses at the selected hour (engine dispatch; reactive power only in AC verification)">
          <PowerFlow current={current} />
        </Card>
        <Card icon={Activity} title="Transformer loading" subtitle="Engine loading fraction; markers at 80 % and 100 %. No temperatures are modelled.">
          <div className="grid grid-cols-2 gap-3">
            <LoadingGauge label="Main transformer" fraction={current.main_transformer_loading_fraction} />
            <LoadingGauge label="Distribution" fraction={dist} hint={`${current.distribution_transformers_available}/2 in service`} />
          </div>
        </Card>
      </div>
      <Card icon={Cable} title="Single-line diagram at selected hour" subtitle="Click an element to select the asset on every screen; flow animation shows direction of active power">
        <SingleLine step={current} />
      </Card>
      <AcVerification run={run} steps={steps} current={current} step={step} />
      <TwinCard kinds={['substation']} step={current} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card icon={PlugZap} title="Point of common coupling" subtitle="Import, export and unserved load">
          <TimeChart labels={series.labels} step={step} yName="MW" thresholds={[{ value: 15, label: 'import limit', color: STATUS.warn }]} series={[
            { name: 'Import', data: series.importMw, color: ENTITY.import, area: true },
            { name: 'Export', data: series.exportMw, color: ENTITY.export, area: true },
            { name: 'Unserved', data: series.unservedMw, color: ENTITY.leakage, dashed: true }]} />
        </Card>
        <Card icon={Activity} title="Served load by category" subtitle="Stacked MW">
          <TimeChart labels={series.labels} step={step} yName="MW" series={LOAD_GROUPS.map(g => ({ name: g.name, data: series.loadGroupMw(g.keys), color: g.color, type: 'bar' as const, stack: 'load' }))} />
        </Card>
        <Card icon={Activity} title="Transformer loading" subtitle="Warning 80 %, continuous limit 100 %" className="lg:col-span-2">
          <TimeChart labels={series.labels} step={step} yName="fraction" thresholds={[{ value: 0.8, label: '80%', color: STATUS.warn }, { value: 1, label: '100%', color: STATUS.crit }]} series={[
            { name: 'Distribution transformers', data: series.distributionLoading, color: ENTITY.distTrf },
            { name: 'Main transformer', data: series.mainLoading, color: ENTITY.mainTrf }]} />
        </Card>
      </div>
    </div>} />;
}
