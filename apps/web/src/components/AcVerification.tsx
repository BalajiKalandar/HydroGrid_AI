import { Activity, Gauge, RefreshCw, Zap } from 'lucide-react';
import { errorText, useAssets, useCreateRun } from '../api.ts';
import { useApp } from '../store.ts';
import { AC_BRANCHES, AC_BUSES, AC_LIMITS, acOf, acSeries, acSummaryOf, issueKind, loadingBand, NETWORK_STATUS, voltageBand, type AcStep, type Band } from '../lib/acflow.ts';
import { istShort, mw, mwh, pct } from '../lib/format.ts';
import { ENTITY, STATUS } from '../lib/palette.ts';
import type { RunDetail, RunRequest, Step } from '../lib/types.ts';
import { TimeChart } from './Chart.tsx';
import { Badge, Button, Card, Empty, Stat, Status, TABLE, type StatusKind } from './ui.tsx';

const BAND_STATUS: Record<Band, [StatusKind, string]> = {
  ok: ['ok', 'within limits'], warning: ['warn', 'warning'], violation: ['alarm', 'violation'], off: ['off', 'de-energised'],
};
const BAND_COLOR: Record<Band, string> = { ok: STATUS.ok, warning: STATUS.warn, violation: STATUS.crit, off: STATUS.off };
const pu = (v: number | null | undefined, digits = 3) => (v === null || v === undefined ? '—' : `${v.toFixed(digits)} pu`);

/**
 * P3 AC load-flow verification (B3). Shown for runs created with ac_load_flow; other runs get a one-click re-run of the
 * same request with verification on (a new simulation, never actuation). The AC result reports limit breaches only.
 */
export function AcVerification({ run, steps, current, step }: { run: RunDetail; steps: Step[]; current: Step; step: number }) {
  const summary = acSummaryOf(run);
  if (!summary) return <NotVerified run={run} />;
  const ac = acOf(current);
  const series = acSeries(steps);
  const labels = steps.map(s => istShort(s.timestamp_utc));
  const vTone = summary.min_voltage_pu !== null && summary.max_voltage_pu !== null
    && (summary.min_voltage_pu < AC_LIMITS.voltageMinPu || summary.max_voltage_pu > AC_LIMITS.voltageMaxPu) ? 'bad' : 'good';
  return (
    <Card icon={Zap} title="AC load-flow verification" subtitle="Balanced Newton–Raphson load flow of the committed dispatch; reports breaches, never changes the dispatch ledger"
      actions={<div className="flex gap-1"><Badge tone="green">AC verified run</Badge><Badge tone="amber" title={NETWORK_STATUS}>provisional network parameters</Badge></div>}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Stat label="Hours solved" value={`${summary.steps_solved}/${steps.length}`} hint={summary.steps_de_energised ? `${summary.steps_de_energised} de-energised (grid outage)` : 'all hours energised'} />
          <Stat label="Hours with violations" value={String(summary.steps_with_violations)} tone={summary.steps_with_violations ? 'bad' : 'good'}
            hint={Object.entries(summary.violation_counts).map(([k, n]) => `${issueKind(k)} ×${n}`).join(', ') || 'none'} />
          <Stat label="Hours with warnings" value={String(summary.steps_with_warnings)} tone={summary.steps_with_warnings ? 'warn' : 'good'} hint={`loading ≥ ${pct(AC_LIMITS.loadingWarning, 0)}`} />
          <Stat label="Voltage range" value={`${summary.min_voltage_pu?.toFixed(3) ?? '—'}–${summary.max_voltage_pu?.toFixed(3) ?? '—'}`} tone={vTone}
            hint={`limits ${AC_LIMITS.voltageMinPu}–${AC_LIMITS.voltageMaxPu} pu`} />
          <Stat label="Max branch loading" value={pct(Math.max(summary.max_line_loading_fraction ?? 0, summary.max_transformer_loading_fraction ?? 0))}
            tone={loadingBand(Math.max(summary.max_line_loading_fraction ?? 0, summary.max_transformer_loading_fraction ?? 0)) === 'ok' ? 'good' : 'warn'}
            hint={`lines ${pct(summary.max_line_loading_fraction ?? 0)} · transformers ${pct(summary.max_transformer_loading_fraction ?? 0)}`} />
          <Stat label="AC losses" value={mwh(summary.ac_losses_wh, 2)} hint={`surrogate ${mwh(summary.simplified_losses_wh, 2)}`} />
        </div>
        <div className="grid gap-4 xl:grid-cols-[1fr_1fr]">
          <HourDetail ac={ac} step={current} hour={step + 1} />
          <div className="space-y-4">
            <TimeChart labels={labels} step={step} yName="pu" height={200} thresholds={[
              { value: AC_LIMITS.voltageMinPu, label: `${AC_LIMITS.voltageMinPu} pu`, color: STATUS.crit },
              { value: AC_LIMITS.voltageMaxPu, label: `${AC_LIMITS.voltageMaxPu} pu`, color: STATUS.crit }]}
              series={[{ name: 'Lowest bus voltage', data: series.minV, color: ENTITY.import }, { name: 'Highest bus voltage', data: series.maxV, color: ENTITY.export }]} />
            <TimeChart labels={labels} step={step} yName="fraction" height={200} thresholds={[
              { value: AC_LIMITS.loadingWarning, label: pct(AC_LIMITS.loadingWarning, 0), color: STATUS.warn },
              { value: AC_LIMITS.loadingLimit, label: pct(AC_LIMITS.loadingLimit, 0), color: STATUS.crit }]}
              series={[{ name: 'Highest transformer loading', data: series.maxTrf, color: ENTITY.distTrf }, { name: 'Highest line loading', data: series.maxLine, color: ENTITY.mainTrf }]} />
          </div>
        </div>
        <Card icon={Activity} title="Network losses: AC result versus simplified surrogate" subtitle="Same hours, same dispatch; the dispatch ledger keeps the simplified value">
          <TimeChart labels={labels} step={step} yName="MW" height={200} series={[
            { name: 'AC losses', data: series.acLossesMw, color: ENTITY.hydro },
            { name: 'Simplified 2% surrogate', data: series.simplifiedLossesMw, color: ENTITY.grossHead, dashed: true }]} />
        </Card>
        <p className="text-xs text-ink-3">
          {summary.solver}. Largest PCC difference versus the simplified balance {mw(summary.max_abs_pcc_delta_vs_simplified_w)};
          largest power-balance residuals {summary.max_abs_residual_active_w.toExponential(1)} W and {summary.max_abs_residual_reactive_var.toExponential(1)} var.
          Line and transformer impedances are provisional screening values, not an approved grid study.
        </p>
      </div>
    </Card>
  );
}

function HourDetail({ ac, step, hour }: { ac?: AcStep; step: Step; hour: number }) {
  const { assetId, setAsset } = useApp();
  const assets = useAssets();
  const idOf = (code: string | null) => (code ? assets.data?.features.find(f => f.properties.asset_code === code)?.id : undefined);
  if (!ac) return <Empty>No AC result stored for hour {hour}.</Empty>;
  const deEnergised = ac.status !== 'solved';
  const issues = [...ac.violations.map(v => ({ ...v, band: 'violation' as Band })), ...ac.warnings.map(v => ({ ...v, band: 'warning' as Band }))];
  const row = (code: string | null, children: React.ReactNode, key: string) => {
    const id = idOf(code);
    return (
      <tr key={key} className={`${id ? 'cursor-pointer hover:bg-panel-3' : ''} ${id && id === assetId ? 'bg-panel-3' : ''}`} onClick={() => id && setAsset(id)}>{children}</tr>
    );
  };
  return (
    <div className="space-y-3 rounded-md border border-line bg-panel-2 p-3" data-ac-hour={hour}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold text-ink">Hour {hour}</span>
        {deEnergised ? <Status kind="off">de-energised · grid outage, no islanding</Status> : <Status kind={ac.violations.length ? 'alarm' : ac.warnings.length ? 'warn' : 'ok'}>
          {ac.violations.length ? `${ac.violations.length} violation(s)` : ac.warnings.length ? `${ac.warnings.length} warning(s)` : 'all within limits'}</Status>}
        {ac.tie_closed && <Badge tone="violet">LV tie switch closed</Badge>}
        {ac.transformers_out_of_service.length > 0 && <Badge tone="red">out of service: {ac.transformers_out_of_service.join(', ')}</Badge>}
      </div>
      {issues.length > 0 && (
        <ul className="space-y-1 text-xs">{issues.map((x, i) => (
          <li key={i}><Status kind={BAND_STATUS[x.band][0]}>{issueKind(x.kind)}</Status> <span className="text-ink-2">{x.element}: {x.kind.includes('voltage') ? pu(x.value) : x.kind.includes('limit') && x.element === 'GRD001' ? `${mw(x.value)} (limit ${mw(x.limit)})` : `${pct(x.value)} (limit ${pct(x.limit, 0)})`}</span></li>
        ))}</ul>
      )}
      <table className={TABLE} aria-label="Bus voltages">
        <thead><tr><th>Bus</th><th>kV</th><th>Voltage</th><th className="w-40">Band {AC_LIMITS.voltageMinPu}–{AC_LIMITS.voltageMaxPu} pu</th></tr></thead>
        <tbody className="tabular-nums">{AC_BUSES.map(b => {
          const v = ac.bus_voltage_pu[b.id];
          const band = voltageBand(v);
          return row(b.assetCode, <>
            <td className="text-ink-2"><span className="font-mono text-[11px] text-ink-3">{b.id}</span> {b.label}</td>
            <td>{b.kv}</td>
            <td><span className="sr-only">{BAND_STATUS[band][1]} </span>{pu(v)}</td>
            <td><VoltageBar value={v} band={band} /></td>
          </>, b.id);
        })}</tbody>
      </table>
      <table className={TABLE} aria-label="Branch loading">
        <thead><tr><th>Branch</th><th>Loading</th><th className="w-40">0–{pct(AC_LIMITS.loadingLimit * 1.2, 0)}</th></tr></thead>
        <tbody className="tabular-nums">{AC_BRANCHES.map(b => {
          const f = b.kind === 'line' ? ac.line_loading_fraction[b.id] : ac.transformer_loading_fraction[b.id];
          const band = loadingBand(f);
          return row(b.assetCode, <>
            <td className="text-ink-2">{b.label}</td>
            <td><span className="sr-only">{BAND_STATUS[band][1]} </span>{f === undefined ? 'out of service' : pct(f)}</td>
            <td><LoadingBar value={f} band={band} /></td>
          </>, b.id);
        })}</tbody>
      </table>
      <table className={TABLE} aria-label="Point of common coupling, AC versus simplified">
        <thead><tr><th>Point of common coupling</th><th>AC</th><th>Simplified</th><th>Δ</th></tr></thead>
        <tbody className="tabular-nums">
          <tr><td className="text-ink-2">Net import (+) / export (−)</td><td>{mw(ac.pcc_active_w)}</td><td>{mw(step.import_w - step.export_w)}</td><td>{mw(ac.delta_vs_simplified.pcc_active_w, 3)}</td></tr>
          <tr><td className="text-ink-2">Losses</td><td>{mw(ac.losses_w, 3)}</td><td>{mw(step.losses_w, 3)}</td><td>{mw(ac.delta_vs_simplified.losses_w, 3)}</td></tr>
          <tr><td className="text-ink-2">Reactive power at PCC</td><td>{(ac.pcc_reactive_var / 1e6).toFixed(2)} Mvar</td><td className="text-ink-3">not modelled</td><td /></tr>
        </tbody>
      </table>
    </div>
  );
}

/** Position of a per-unit voltage on a 0.90–1.10 scale with the permitted band shaded. */
function VoltageBar({ value, band }: { value?: number; band: Band }) {
  const lo = 0.9, hi = 1.1, at = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100))}%`;
  return (
    <div className="relative h-2.5 rounded-sm bg-panel-3" aria-hidden>
      <div className="absolute inset-y-0 bg-ok/20" style={{ left: at(AC_LIMITS.voltageMinPu), right: `calc(100% - ${at(AC_LIMITS.voltageMaxPu)})` }} />
      {value !== undefined && <div className="absolute -top-0.5 h-3.5 w-1 -translate-x-1/2 rounded-sm" style={{ left: at(value), background: BAND_COLOR[band] }} />}
    </div>
  );
}

function LoadingBar({ value, band }: { value?: number; band: Band }) {
  const scale = AC_LIMITS.loadingLimit * 1.2, at = (v: number) => `${Math.max(0, Math.min(100, (v / scale) * 100))}%`;
  return (
    <div className="relative h-2.5 rounded-sm bg-panel-3" aria-hidden>
      {value !== undefined && <div className="absolute inset-y-0 left-0 rounded-sm" style={{ width: at(value), background: BAND_COLOR[band] }} />}
      <div className="absolute inset-y-0 w-px bg-warn" style={{ left: at(AC_LIMITS.loadingWarning) }} />
      <div className="absolute inset-y-0 w-px bg-crit" style={{ left: at(AC_LIMITS.loadingLimit) }} />
    </div>
  );
}

function NotVerified({ run }: { run: RunDetail }) {
  const create = useCreateRun();
  const setRun = useApp(s => s.setRun);
  const rerun = async () => {
    const { schema_version = '1.0.0', scenario_id, dispatch_mode, duration_hours, start_utc, manual_pump_fraction } = { ...run, ...run.request };
    const result = await create.mutateAsync({ schema_version, scenario_id: scenario_id as RunRequest['scenario_id'], dispatch_mode: dispatch_mode!, duration_hours: duration_hours!, start_utc: start_utc!,
      ...(dispatch_mode === 'manual' && manual_pump_fraction != null ? { manual_pump_fraction } : {}), ac_load_flow: true });
    setRun(result.run.simulation_run_id);
  };
  return (
    <Card icon={Gauge} title="AC load-flow verification" subtitle="Optional check of bus voltages, line and transformer loading for the committed dispatch">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-sm text-ink-2">This run used the simplified active-power balance only. Re-running the same scenario, mode and start with AC verification
          creates a separate run (the dispatch is identical; the AC result is added beside it).</p>
        <Button onClick={rerun} disabled={create.isPending}><RefreshCw size={14} className={create.isPending ? 'animate-spin' : ''} />{create.isPending ? 'Simulating…' : 'Re-run with AC verification'}</Button>
      </div>
      {create.isError && <p className="mt-2 text-sm text-red-300">{errorText(create.error)}</p>}
    </Card>
  );
}
