import { useState } from 'react';
import { CalendarClock, ListOrdered, TrendingUp } from 'lucide-react';
import { errorText, useForecast, useRun } from '../api.ts';
import { useApp } from '../store.ts';
import { FORECAST_MIN_STEP, forecastSeries, OBJECTIVES, rankCandidates, RANKING_LABEL, type Forecast, type Objective } from '../lib/forecast.ts';
import { istLabel, m3, mcm, mwh, MODE_LABEL, signedMwh } from '../lib/format.ts';
import { ENTITY, MODE_COLOR } from '../lib/palette.ts';
import { TimeChart } from './Chart.tsx';
import { Badge, Button, Card, Empty, Status, TABLE } from './ui.tsx';

/**
 * B2 look-ahead: a causal 24-hour forecast issued at the selected hour of the selected run, with the four (three
 * fixed + manual) dispatch modes simulated under identical predicted inputs and ranked by the engine. Advisory:
 * not persisted, not executable, human approval required.
 */
export function ForecastPanel() {
  const { runId, step, setStep } = useApp();
  const run = useRun(runId);
  const forecast = useForecast();
  const [objective, setObjective] = useState<Objective>('balanced');
  const shown = forecast.data && forecast.data.simulation_run_id === runId ? forecast.data : undefined;
  const enough = step >= FORECAST_MIN_STEP;
  const issue = () => runId && forecast.mutate({ runId, as_of_step: step, objective }, {
    onSuccess: f => useApp.setState({ forecastMark: { runId: f.simulation_run_id, asOf: f.as_of_step, horizon: f.horizon_hours } }) });
  return (
    <Card icon={CalendarClock} title="24-hour look-ahead" subtitle="Causal forecast from the selected run and hour; every mode simulated under the same predicted inputs"
      actions={<div className="flex gap-1"><Badge tone="amber">synthetic history · no accuracy claim</Badge><Badge tone="slate">advisory · not executable</Badge></div>}>
      {!run.data ? <Empty>Select a simulation run in the header first.</Empty> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-3 text-sm">
            <div className="text-xs text-ink-2">From<div className="mt-1 font-medium text-ink">{run.data.scenario_id} · {MODE_LABEL[run.data.dispatch_mode]} · end of hour {step + 1}</div></div>
            <label className="text-xs text-ink-2">Objective
              <select className="mt-1 block px-2 py-1 text-sm" value={objective} onChange={e => setObjective(e.target.value as Objective)} aria-label="Forecast objective">
                {OBJECTIVES.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            </label>
            <Button onClick={issue} disabled={!enough || forecast.isPending}><TrendingUp size={14} />{forecast.isPending ? 'Forecasting…' : 'Forecast next 24 h'}</Button>
            <span className="text-xs text-ink-3">{OBJECTIVES.find(o => o.id === objective)?.hint}</span>
          </div>
          {!enough && (
            <p className="text-sm text-ink-2">The forecast needs 24 completed hours of history. Move the timeline to hour {FORECAST_MIN_STEP + 1} or later
              {run.data.duration_hours > FORECAST_MIN_STEP && <> — <button className="text-accent hover:underline" onClick={() => setStep(FORECAST_MIN_STEP)}>jump to hour {FORECAST_MIN_STEP + 1}</button></>}.</p>
          )}
          {forecast.isError && <p className="text-sm text-red-300">{errorText(forecast.error)}</p>}
          {shown ? <ForecastView f={shown} stale={shown.as_of_step !== step || shown.recommendation.objective !== objective} /> : enough && !forecast.isPending && <Empty>Issue a forecast to compare the modes over the next 24 hours.</Empty>}
        </div>
      )}
    </Card>
  );
}

type Schedule = NonNullable<Forecast['schedule']>;

/** Advisory hourly mode schedule; one cell per forecast hour, coloured and labelled by mode (never colour alone). */
function ScheduleCard({ s, labels }: { s: Schedule; labels: string[] }) {
  return (
    <Card icon={CalendarClock} title="Hourly mode schedule" subtitle={s.changed_hours
      ? `${s.changed_hours} of 24 hours differ from ${MODE_LABEL[s.base_mode]}; ranked no worse than it`
      : `No hour improves on ${MODE_LABEL[s.base_mode]}; keep the fixed mode`}>
      <div className="flex flex-wrap items-center gap-2 pb-2">
        <Badge tone="amber">requires human approval</Badge><Badge tone="slate">not executable</Badge>
      </div>
      <ol className="grid grid-cols-12 gap-1 text-[10px] sm:grid-cols-24" aria-label="Hourly dispatch modes">
        {s.hourly_modes.map((m, i) => (
          <li key={i} title={`${labels[i] ?? `+${i} h`}: ${MODE_LABEL[m]}`} className={`rounded px-0.5 py-1 text-center text-ink ${m !== s.base_mode ? 'ring-1 ring-ink-2' : ''}`}
            style={{ background: `color-mix(in srgb, ${MODE_COLOR[m]} 45%, transparent)` }}>
            <div className="tabular-nums text-ink-3">{labels[i] ?? i}</div><div className="font-semibold">{MODE_LABEL[m].split(' ')[0]}</div>
          </li>))}
      </ol>
      <p className="mt-2 text-xs text-ink-3">
        Schedule totals: water shortfall {m3(s.water_shortfall_m3)} · unserved {mwh(s.electricity_unserved_wh, 2)} · spill {m3(s.spill_m3)} ·
        net exchange {signedMwh(s.net_export_wh)} · upper at +24 h {mcm(s.upper_storage_end_m3)}. Each hour tries every automatic mode and
        finishes the day on {MODE_LABEL[s.base_mode]}; a one-step rollout improvement, not a global optimum.
      </p>
    </Card>
  );
}

function ForecastView({ f, stale }: { f: Forecast; stale: boolean }) {
  const s = forecastSeries(f);
  const ranked = rankCandidates(f.candidates);
  const rec = f.recommendation;
  return (
    <div className="space-y-4" data-forecast-id={f.forecast_id}>
      {stale && <p className="text-xs text-warn">Showing the forecast issued at hour {f.as_of_step + 1} ({OBJECTIVES.find(o => o.id === rec.objective)?.label}); issue again for the current selection.</p>}
      <div className="rounded-md border border-line-strong bg-panel-2 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-3">Engine-ranked mode</span>
          <span className="inline-flex items-center gap-1.5 text-base font-semibold text-ink"><span className="h-2.5 w-2.5 rounded-full" style={{ background: MODE_COLOR[rec.dispatch_mode] }} aria-hidden />{MODE_LABEL[rec.dispatch_mode]}</span>
          <Badge tone="amber">requires human approval</Badge><Badge tone="slate">not executable</Badge>
        </div>
        <p className="mt-1 text-sm text-ink-2">{rec.rationale}</p>
        <p className="mt-1 text-xs text-ink-3">Ranking order: {rec.ranking_order.map(k => RANKING_LABEL[k] ?? k).join(' → ')}. Issued for {istLabel(f.issued_at_utc)} onward from history since {istLabel(f.history_start_utc)}.</p>
      </div>
      {f.schedule && <ScheduleCard s={f.schedule} labels={s.labels} />}
      <Card icon={ListOrdered} title="Modes under the same forecast" subtitle="Lower is better on each key, compared in order; equal keys share a rank">
        <table className={TABLE} aria-label="Forecast mode ranking">
          <thead><tr><th>Rank</th><th>Mode</th><th>Validation</th><th>Water shortfall</th><th>Unserved electricity</th><th>Spill</th><th>Net exchange</th><th>Pump energy</th><th>Upper at +24 h</th><th>Lower at +24 h</th></tr></thead>
          <tbody className="tabular-nums text-ink">{ranked.map(c => (
            <tr key={c.dispatch_mode} className={c.dispatch_mode === rec.dispatch_mode ? 'bg-panel-3' : ''}>
              <td>{c.rank ?? '—'}{c.tied && <span className="ml-1 text-xs text-ink-3">tie</span>}</td>
              <td><span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: MODE_COLOR[c.dispatch_mode] }} aria-hidden />{MODE_LABEL[c.dispatch_mode]}{c.dispatch_mode === f.dispatch_mode && <span className="text-xs text-ink-3">(charted)</span>}</span></td>
              <td>{c.feasible ? <Status kind="ok">balances pass</Status> : <Status kind="alarm">rejected · {c.rejection_reason?.replace(/_/g, ' ')}</Status>}</td>
              <td>{c.water_shortfall_m3 === null ? '—' : m3(c.water_shortfall_m3)}</td>
              <td>{c.electricity_unserved_wh === null ? '—' : mwh(c.electricity_unserved_wh, 2)}</td>
              <td>{c.spill_m3 === null ? '—' : m3(c.spill_m3)}</td>
              <td>{c.net_export_wh === null ? '—' : signedMwh(c.net_export_wh)}</td>
              <td>{c.pump_energy_wh === null ? '—' : mwh(c.pump_energy_wh)}</td>
              <td>{c.upper_storage_end_m3 === null ? '—' : mcm(c.upper_storage_end_m3)}</td>
              <td>{c.lower_storage_end_m3 === null ? '—' : mcm(c.lower_storage_end_m3)}</td>
            </tr>
          ))}</tbody>
        </table>
        <p className="mt-2 text-xs text-ink-3">Net exchange + export / − import. Charts below follow the {MODE_LABEL[f.dispatch_mode]} trajectory (the run's own mode).</p>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Forecast storage" subtitle={`${MODE_LABEL[f.dispatch_mode]} trajectory`}>
          <TimeChart labels={s.labels} yName="Upper MCM" y2Name="Lower MCM" height={220} series={[
            { name: 'Upper', data: s.upperMcm, color: ENTITY.upper }, { name: 'Lower', data: s.lowerMcm, color: ENTITY.lower, axis: 1 }]} />
        </Card>
        <Card title="Forecast power" subtitle="MW, same axis">
          <TimeChart labels={s.labels} yName="MW" height={220} series={[
            { name: 'Electricity demand', data: s.demandMw, color: ENTITY.grossHead, dashed: true },
            { name: 'Hydro', data: s.hydroMw, color: ENTITY.hydro }, { name: 'Solar', data: s.solarMw, color: ENTITY.solar },
            { name: 'Return pumps', data: s.pumpMw, color: ENTITY.pump }]} />
        </Card>
        <Card title="Forecast water" subtitle="m³/s, same axis" className="lg:col-span-2">
          <TimeChart labels={s.labels} yName="m³/s" height={200} series={[
            { name: 'Natural inflow', data: s.inflowM3s, color: ENTITY.inflow }, { name: 'Water demand', data: s.waterDemandM3s, color: ENTITY.municipal, dashed: true }]} />
        </Card>
      </div>
      <details className="text-xs text-ink-2">
        <summary className="cursor-pointer text-ink-3 hover:text-ink">Assumptions, validation and provenance</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">{f.limitations.map(l => <li key={l}>{l}</li>)}</ul>
        <p className="mt-2 text-ink-3">
          Model {f.model_version} · {f.data_basis.replace(/_/g, ' ')} · solvers {Object.entries(f.solvers).map(([k, v]) => `${k}: ${v.replace(/_/g, ' ')}`).join('; ')}.
          Max balance residuals: upper {f.validation.max_abs_residual.residual_upper_m3.toExponential(1)} m³, lower {f.validation.max_abs_residual.residual_lower_m3.toExponential(1)} m³,
          electricity {f.validation.max_abs_residual.residual_electricity_w.toExponential(1)} W. Forecast {f.forecast_id.slice(0, 8)} · input {f.input_sha256.slice(0, 12)}.
        </p>
      </details>
    </div>
  );
}
