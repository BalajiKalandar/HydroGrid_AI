import { PhaseTabs } from '../components/PhaseTabs.tsx';
import { TimeChart } from '../components/Chart.tsx';
import { SingleLine } from '../components/SingleLine.tsx';
import { Card, Stat } from '../components/ui.tsx';
import { mw, pct } from '../lib/format.ts';
import { NeedsRun, useRunData } from './common.tsx';

export function Electrical() {
  return <PhaseTabs phase={3} title="Phase 3 · Electrical network (single-line)" monitoring={<NeedsRun><Monitoring /></NeedsRun>} />;
}

const CATEGORIES: [string, string][] = [['residential', '#2563eb'], ['commercial', '#7c3aed'], ['industrial', '#475569'],
  ['agricultural', '#16a34a'], ['water_infrastructure', '#0d9488'], ['station_auxiliary', '#a16207'], ['return_pump', '#ea580c']];

function Monitoring() {
  const { series, current, step } = useRunData();
  if (!series || !current) return null;
  const unserved = Object.values(current.load_unserved_w).reduce((a, b) => a + b, 0);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
        <Stat label="Import (limit 15 MW)" value={mw(current.import_w)} />
        <Stat label="Export (limit 25 MW)" value={mw(current.export_w)} />
        <Stat label="Losses" value={mw(current.losses_w)} hint="2% surrogate" />
        <Stat label="Unserved load" value={mw(unserved)} tone={unserved > 0 ? 'bad' : 'good'} />
        <Stat label="Main TRF loading" value={pct(current.main_transformer_loading_fraction)} />
        <Stat label="Distribution loading" value={pct(current.distribution_transformer_loading_fraction)}
          tone={current.distribution_transformer_loading_fraction >= 0.8 ? 'warn' : 'default'} hint={`${current.distribution_transformers_available}/2 units in service`} />
      </div>
      <Card title="Single-line diagram at selected hour (click an element to select the asset)"><SingleLine step={current} /></Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Point of common coupling">
          <TimeChart labels={series.labels} step={step} yName="MW" thresholds={[{ value: 15, label: 'import limit', color: '#d97706' }]} series={[
            { name: 'Import', data: series.importMw, color: '#d97706', area: true },
            { name: 'Export', data: series.exportMw, color: '#059669', area: true },
            { name: 'Unserved', data: series.unservedMw, color: '#dc2626' }]} />
        </Card>
        <Card title="Served load by category">
          <TimeChart labels={series.labels} step={step} yName="MW" series={CATEGORIES.map(([c, color]) => ({ name: c.replace('_', ' '), data: series.loadMw(c), color, type: 'bar' as const, stack: 'load' }))} />
        </Card>
        <Card title="Transformer loading (warning 80%, limit 100%)" className="lg:col-span-2">
          <TimeChart labels={series.labels} step={step} yName="fraction" thresholds={[{ value: 0.8, label: '80%', color: '#d97706' }, { value: 1, label: '100%', color: '#dc2626' }]} series={[
            { name: 'Distribution transformers', data: series.distributionLoading, color: '#7c3aed' },
            { name: 'Main transformer', data: series.mainLoading, color: '#475569' }]} />
        </Card>
      </div>
    </div>
  );
}
