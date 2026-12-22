import type { ReactNode } from 'react';
import { Activity, Droplets, Waves } from 'lucide-react';
import { useAssets } from '../api.ts';
import { useApp } from '../store.ts';
import {
  HYD_LIMITS, HYD_MAINS, HYD_NETWORK_STATUS, HYD_ZONES, hydIssueKind, hydOf, hydSeries, hydSummaryOf, pressureBand, STAGE_LABEL, STAGE_ORDER,
  stagePower, velocityBand, enginePumping, enginePumpingW, deltaVsEngine, type Band, type HydStep, type Stage,
} from '../lib/hydraulics.ts';
import { istShort, mwh } from '../lib/format.ts';
import { SLOT, STATUS } from '../lib/palette.ts';
import type { RunDetail, Step } from '../lib/types.ts';
import { TimeChart } from './Chart.tsx';
import { RerunButton } from './Rerun.tsx';
import { Badge, Card, Empty, Stat, Status, TABLE, type StatusKind } from './ui.tsx';

/** Pumping stages: validated categorical triple on the dark panel (aqua, blue, yellow). */
const STAGE_COLOR: Record<Stage, string> = { raw: SLOT.aqua, treated: SLOT.blue, irrigation: SLOT.yellow };
const BAND_STATUS: Record<Band, [StatusKind, string]> = { ok: ['ok', 'within limits'], warning: ['warn', 'warning'], violation: ['alarm', 'violation'], idle: ['off', 'no demand'] };
const BAND_COLOR: Record<Band, string> = { ok: STATUS.ok, warning: STATUS.warn, violation: STATUS.crit, idle: STATUS.off };
// Round first so a sub-watt difference never prints as "-0 kW".
const kw = (w: number) => `${(Math.round(w / 1e3) || 0).toLocaleString('en-IN')} kW`;
const ls = (m3s: number) => `${(m3s * 1e3).toFixed(1)} L/s`;

/**
 * P4 steady-state hydraulic verification (B3b, WNTR). Shown for runs created with hydraulic_network; other runs get a
 * re-run button. Reports service pressures, pumped-main lift and power, and breaches; the supply ledger and the
 * electrical pumping load stay the engine's figures (dynamic lift since DR-001; see the pumping-energy comparison).
 */
export function HydraulicVerification({ run, steps, current, step }: { run: RunDetail; steps: Step[]; current: Step; step: number }) {
  const summary = hydSummaryOf(run);
  if (!summary) return (
    <Card icon={Droplets} title="Hydraulic network verification" subtitle="Optional steady-state check of service pressures, pipe velocities and pumping lift">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-sm text-ink-2">This run used the simplified water mass balance only. Re-running the same scenario, mode and start with hydraulic
          verification creates a separate run (supply is identical; the hydraulic result is added beside it).</p>
        <RerunButton run={run} flag="hydraulic_network" label="Re-run with hydraulic verification" />
      </div>
    </Card>
  );
  const h = hydOf(current);
  const s = hydSeries(steps);
  const labels = steps.map(x => istShort(x.timestamp_utc));
  const engine = enginePumping(summary);
  const ratio = engine.wh > 0 ? summary.hydraulic_pumping_wh / engine.wh : null;
  const pTone = summary.min_service_pressure_m !== null && summary.max_service_pressure_m !== null
    && (summary.min_service_pressure_m < HYD_LIMITS.pressureMinM || summary.max_service_pressure_m > HYD_LIMITS.pressureMaxM) ? 'bad' : 'good';
  return (
    <Card icon={Droplets} title="Hydraulic network verification" subtitle="Steady-state solve of the committed supply each hour; reports breaches, never changes the supply ledger"
      actions={<div className="flex gap-1"><Badge tone="green">hydraulics verified run</Badge><Badge tone="amber" title={HYD_NETWORK_STATUS}>provisional network parameters</Badge></div>}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Stat label="Hours solved" value={`${summary.steps_solved}/${steps.length}`} />
          <Stat label="Hours with violations" value={String(summary.steps_with_violations)} tone={summary.steps_with_violations ? 'bad' : 'good'}
            hint={Object.entries(summary.violation_counts).map(([k, n]) => `${hydIssueKind(k)} ×${n}`).join(', ') || 'none'} />
          <Stat label="Service pressure" value={`${summary.min_service_pressure_m?.toFixed(1) ?? '—'}–${summary.max_service_pressure_m?.toFixed(1) ?? '—'} m`} tone={pTone}
            hint={`limits ${HYD_LIMITS.pressureMinM}–${HYD_LIMITS.pressureMaxM} m`} />
          <Stat label="Max velocity" value={`${summary.max_velocity_m_s.toFixed(2)} m/s`} tone={summary.steps_with_warnings ? 'warn' : 'good'} hint={`warning above ${HYD_LIMITS.velocityWarningMs} m/s`} />
          <Stat label="Max pump lift needed" value={`${summary.max_required_lift_m.toFixed(0)} m`} hint="over all pumped mains" />
          <Stat label="Pumping energy needed" value={mwh(summary.hydraulic_pumping_wh)} tone={ratio !== null && ratio > 1.05 ? 'warn' : 'default'}
            hint={`${engine.dynamic ? 'engine' : 'engine ledger'} ${mwh(engine.wh)}${ratio !== null ? ` · ×${ratio.toFixed(2)}` : ''}`} />
        </div>
        {ratio !== null && ratio > 1.05 && (
          <p className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-ink-2" data-hyd-energy-gap>
            <b className="text-ink">Pumping energy gap:</b> the hydraulic check needs {mwh(summary.hydraulic_pumping_wh)} over this run; the electricity balance charges{' '}
            {mwh(engine.wh)} ({engine.basis}). The balance and KPIs are not changed by this check. Runs simulated after DR-001 compute pumping from the dynamic lift and should agree.
          </p>
        )}
        {h ? <HourDetail h={h} hour={step + 1} engineLabel={engine.label} pumpingStopped={current.reasons.includes('water_delivery_limited_by_pumping_power')} /> : <Empty>No hydraulic result stored for hour {step + 1}.</Empty>}
        <div className="grid gap-4 lg:grid-cols-2">
          <Card icon={Waves} title="Service pressure envelope" subtitle="Lowest and highest pressure at demand nodes">
            <TimeChart labels={labels} step={step} yName="m" height={220} thresholds={[
              { value: HYD_LIMITS.pressureMinM, label: `${HYD_LIMITS.pressureMinM} m`, color: STATUS.crit },
              { value: HYD_LIMITS.pressureMaxM, label: `${HYD_LIMITS.pressureMaxM} m`, color: STATUS.crit }]}
              series={[{ name: 'Lowest', data: s.minPressure, color: SLOT.violet }, { name: 'Highest', data: s.maxPressure, color: SLOT.aqua }]} />
          </Card>
          <Card icon={Activity} title="Pumping power: hydraulic check versus engine" subtitle="kW; check stacked by stage, engine figure dashed">
            <TimeChart labels={labels} step={step} yName="kW" height={220} series={[
              ...STAGE_ORDER.map(st => ({ name: STAGE_LABEL[st].split(':')[0], data: s.stageKw[st], color: STAGE_COLOR[st], type: 'bar' as const, stack: 'stage' })),
              { name: engine.label, data: s.engineKw, color: '#e6edf3', dashed: true }]} />
          </Card>
        </div>
        <p className="text-xs text-ink-3">
          {summary.solver}. Supply delivered differs from the ledger by {summary.service_delivered_delta_m3.toExponential(1)} m³ and leakage by{' '}
          {summary.leakage_delta_m3.toFixed(1)} m³ over the run; largest node continuity residual {summary.max_continuity_residual_m3_s.toExponential(1)} m³/s.
          Diameters, roughness, tank levels and residual pressures are provisional screening values; pipe lengths are straight lines between registry points.
        </p>
      </div>
    </Card>
  );
}

function HourDetail({ h, hour, engineLabel, pumpingStopped }: { h: HydStep; hour: number; engineLabel: string; pumpingStopped: boolean }) {
  const { assetId, setAsset } = useApp();
  const assets = useAssets();
  const byCode = (code: string | null) => (code ? assets.data?.features.find(f => f.properties.asset_code === code) : undefined);
  const row = (code: string | null, key: string, children: ReactNode) => {
    const f = byCode(code);
    return <tr key={key} className={`${f ? 'cursor-pointer hover:bg-panel-3' : ''} ${f && f.id === assetId ? 'bg-panel-3' : ''}`} onClick={() => f && setAsset(f.id)}>{children}</tr>;
  };
  const issues = [...h.violations.map(v => ({ ...v, band: 'violation' as Band })), ...h.warnings.map(v => ({ ...v, band: 'warning' as Band }))];
  const stages = stagePower(h);
  return (
    <div className="space-y-3 rounded-md border border-line bg-panel-2 p-3" data-hyd-hour={hour}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold text-ink">Hour {hour}</span>
        <Status kind={h.violations.length ? 'alarm' : h.warnings.length ? 'warn' : 'ok'}>
          {h.violations.length ? `${h.violations.length} violation(s)` : h.warnings.length ? `${h.warnings.length} warning(s)` : 'all within limits'}</Status>
        <span className="text-xs text-ink-3">lower reservoir source head {h.lower_source_head_m.toFixed(1)} m</span>
      </div>
      {pumpingStopped && (
        <p className="text-xs text-ink-2" data-hyd-pumping-stopped>
          <Status kind="warn">pumped delivery limited</Status>{' '}
          The engine limited pumped water delivery this hour because pumping power was not available; the network is checked at the reduced flow, and the shortfall is recorded in the supply ledger above.
        </p>
      )}
      {issues.length > 0 && (
        <ul className="space-y-1 text-xs">{issues.map((x, i) => (
          <li key={i}><Status kind={BAND_STATUS[x.band][0]}>{hydIssueKind(x.kind)}</Status> <span className="text-ink-2">{x.element}: {
            x.kind === 'pumping_power_not_served' ? `${(x.value * 100).toFixed(0)} % of water-infrastructure load served while pumped water is delivered`
              : x.kind.includes('pressure') && x.kind !== 'pressure_deficient_delivery' ? `${x.value.toFixed(1)} m (limit ${x.limit} m)`
                : x.kind === 'pressure_deficient_delivery' ? `${ls(x.value)} of ${ls(x.limit)} delivered` : `${x.value.toFixed(2)} m/s (limit ${x.limit} m/s)`}</span></li>
        ))}</ul>
      )}
      <div className="grid items-start gap-3 2xl:grid-cols-2">
        <table className={TABLE} aria-label="Service zone pressures">
          <thead><tr><th>Demand node</th><th>Pressure</th><th className="w-32">Band {HYD_LIMITS.pressureMinM}–{HYD_LIMITS.pressureMaxM} m</th><th>Delivered / requested</th><th>Leak</th></tr></thead>
          <tbody className="tabular-nums">{HYD_ZONES.map(z => {
            const sv = h.service[z.id];
            const band = pressureBand(sv?.pressure_m, sv);
            return row(z.assetCode, z.id, <>
              <td className="text-ink-2"><span className="font-mono text-[11px] text-ink-3">{z.id}</span> {byCode(z.assetCode)?.properties.name ?? ''}</td>
              <td><span className="sr-only">{BAND_STATUS[band][1]} </span>{sv ? `${sv.pressure_m.toFixed(1)} m` : '—'}</td>
              <td><PressureBar value={sv?.pressure_m} band={band} /></td>
              <td>{sv ? `${ls(sv.delivered_m3_s)} / ${ls(sv.requested_m3_s)}` : '—'}</td>
              <td className={sv?.leak_m3_s ? 'text-red-300' : 'text-ink-3'}>{sv?.leak_m3_s ? ls(sv.leak_m3_s) : '—'}</td>
            </>);
          })}</tbody>
        </table>
        <table className={TABLE} aria-label="Pumped mains">
          <thead><tr><th>Pumped main</th><th>Flow</th><th>Velocity</th><th>Lift needed</th><th>Power</th></tr></thead>
          <tbody className="tabular-nums">{STAGE_ORDER.flatMap(st => [
            <tr key={st} className="bg-panel"><td colSpan={4} className="text-xs font-semibold text-ink"><span className="mr-1.5 inline-block h-2 w-2 rounded-sm" style={{ background: STAGE_COLOR[st] }} aria-hidden />{STAGE_LABEL[st]}</td><td className="text-xs font-semibold text-ink">{kw(stages[st])}</td></tr>,
            ...HYD_MAINS.filter(m => m.stage === st).map(m => {
              const t = h.transmission[m.id];
              const vb = velocityBand(t?.velocity_m_s);
              return row(m.assetCode, m.id, <>
                <td className="pl-4 text-ink-2"><span className="font-mono text-[11px] text-ink-3">{m.id}</span> <span className="text-[11px] text-ink-3">{(m.lengthM / 1000).toFixed(1)} km · Ø{(m.diameterM * 1000).toFixed(0)} mm</span></td>
                <td>{t ? ls(t.flow_m3_s) : '—'}</td>
                <td style={{ color: vb === 'warning' ? STATUS.warn : undefined }}>{t ? `${t.velocity_m_s.toFixed(2)} m/s` : '—'}</td>
                <td>{t ? `${t.required_lift_m.toFixed(1)} m` : '—'}</td>
                <td>{t ? kw(t.pumping_power_w) : '—'}</td>
              </>);
            }),
          ])}</tbody>
          <tfoot className="tabular-nums text-ink">
            <tr><td colSpan={4} className="pt-2 font-semibold">Total needed (hydraulic check)</td><td className="pt-2 font-semibold" data-hyd-total-w={h.pumping_power_w}>{kw(h.pumping_power_w)}</td></tr>
            <tr><td colSpan={4} className="text-ink-2">{engineLabel}</td><td>{kw(enginePumpingW(h))}</td></tr>
            <tr><td colSpan={4} className="text-ink-2">Difference</td><td>{kw(deltaVsEngine(h).pumping_power_w)}</td></tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function PressureBar({ value, band }: { value?: number; band: Band }) {
  const max = HYD_LIMITS.pressureMaxM * 1.5, at = (v: number) => `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
  return (
    <div className="relative h-2.5 rounded-sm bg-panel-3" aria-hidden>
      <div className="absolute inset-y-0 bg-ok/20" style={{ left: at(HYD_LIMITS.pressureMinM), right: `calc(100% - ${at(HYD_LIMITS.pressureMaxM)})` }} />
      {value !== undefined && <div className="absolute -top-0.5 h-3.5 w-1 -translate-x-1/2 rounded-sm" style={{ left: at(value), background: BAND_COLOR[band] }} />}
    </div>
  );
}
