"""Causal 24 h baseline forecasts. No realized forcing, scenario catalog or future steps are read.

Forecast rollout calls the existing constrained hourly engine with a constructed scenario containing
only persistent *currently known* outages. This module never calls run_simulation/window/annual_forcing.
"""
from copy import deepcopy
from datetime import timedelta
from pathlib import Path
from statistics import mean
from uuid import uuid5

from .config import canonical_sha256, read_config
from .contracts import RunRequest
from .forecast_contracts import ForecastInput, LOADS
from .phases.watershed.reservoir import area_m2
from .phases.water import network as water
from .simulation.engine import _context, _code_hash, step, RUN_NAMESPACE
from .simulation.settings import Scenario, require_hour_utc
from .simulation.validation import SimulationValidationError

VERSION = 'HG001-forecast-b2-v1'
RESIDUALS = ('residual_upper_m3', 'residual_lower_m3', 'residual_system_m3', 'residual_supply_ledger_m3', 'residual_electricity_w')
LIMITATIONS = [
    'Synthetic simulation-history baseline; not calibrated to field observations. No accuracy claim or prediction interval.',
    'Exactly 24 completed hours required. Weather repeats the preceding day; inflow persists the last six-hour mean.',
    'Wind is provisionally 2 m/s (not stored in historical steps); evaporation depth is inferred from historical surface loss.',
    'Demand profiles are design shapes scaled to historical daily means; water demand persists its historical daily mean.',
    'Current equipment/grid outages persist throughout the horizon; no future fault plans, recoveries or demand overrides are read.',
    'Unmetered leaks are not inferred from injected truth; unexpected faults and rainfall changes are not predicted.',
    'Electrical and hydraulic networks retain labelled simplified fallbacks; AC voltage and pressure feasibility are not established.',
    'Recommendation compares fixed dispatch modes. The hourly schedule is a one-step policy-rollout improvement on the best '
    'fixed mode (never ranked worse than it), not a globally optimal schedule. Human review required; no actuation.',
]
AUTOMATIC = ('water_priority', 'grid_priority', 'hybrid')


def _known_scenario(req, start):
    last = req.history[-1]
    events = []
    for statuses, event, prefix in [(last.hydro_unit_status, 'turbine_trip', 'HG001-P2-TRB'),
                                     (last.pump_unit_status, 'pump_trip', 'HG001-P4-PMP')]:
        for i, status in enumerate(statuses):
            if status == 'faulted':
                events.append((event, f'{prefix}{i + 1:03}'))
    if last.grid_outage:
        events.append(('grid_outage', 'HG001-P3-GRD001'))
    for i in range(2 - last.distribution_transformers_available):
        events.append(('transformer_outage', f'HG001-P3-TRF{2 + i:03}'))
    return Scenario.model_validate(dict(scenario_id=req.scenario_id, name='Causal forecast; known outages held',
        mandatory=False, implementation_status='forecast_assumption', duration_hours=24, default_start_utc=start,
        initial_state={}, demand_overrides={}, sensor_events=[], expected_behaviour='Forecast, not realized truth',
        physical_events=[dict(event_type=e, target_asset_code=a, start_offset_h=0, duration_h=24, parameters={}) for e, a in events]))


def _prepare(req):
    last = req.history[-1]
    start = last.interval_end_utc
    request = RunRequest(schema_version='1.0.0', scenario_id=req.scenario_id, dispatch_mode=req.dispatch_mode,
                         start_utc=start, duration_hours=24, manual_pump_fraction=req.manual_pump_fraction)
    ctx = _context(request, _known_scenario(req, start))
    case = ctx['case']
    for key, value in [('upper', last.upper_storage_end_m3), ('lower', last.lower_storage_end_m3)]:
        if not case[key]['min_storage_m3'] <= value <= case[key]['full_storage_m3']:
            raise ValueError(f'Initial {key} storage is outside design limits')
    # Fit only daily means; shape parameters remain the documented design prior.
    for name in LOADS:
        scale = mean(h.load_demand_w[name] for h in req.history) / ctx['demand'][name]['average_w']
        for key in ('average_w', 'peak_w'):
            ctx['demand'][name][key] *= scale
    w = case['water']
    targets = {name: mean(h.water_demand_m3[name] for h in req.history) for name in last.water_demand_m3}
    w.update(environmental_flow_m3_s=targets['environment'] / 3600,
             municipal_delivered_m3_day=targets['municipal'] * 24,
             industrial_delivered_m3_day=targets['industrial'] * 24,
             agricultural_delivered_m3_year=targets['agricultural'] * 8760)
    # DR-001: water_infrastructure is treatment and auxiliaries only (profiled, scaled above); distribution and
    # irrigation pumping follow from the forecast water service and the dynamic lift inside the engine step.
    initial = dict(upper_m3=last.upper_storage_end_m3, lower_m3=last.lower_storage_end_m3,
        upper_recycled_m3=last.upper_recycled_end_m3, transit_to_upper_m3=last.transit_to_upper_end_m3,
        transit_to_lower_m3=last.transit_to_lower_end_m3,
        **{k: v for k, v in (('tank_municipal_m3', last.tank_municipal_end_m3), ('tank_industrial_m3', last.tank_industrial_end_m3)) if v is not None})
    inflow = mean(h.natural_inflow_m3 for h in req.history[-6:])
    reduction = case['solar']['planning_area_m2'] * case['solar']['covered_evaporation_reduction_fraction']
    rows = []
    for i, h in enumerate(req.history):
        area = max(0, area_m2(h.upper_storage_start_m3, case['upper']) - reduction)
        evaporation = h.upper_evaporation_m3 * 1000 / area if area else 0
        rows.append(dict(timestamp_utc=(require_hour_utc(start) + timedelta(hours=i)).strftime('%Y-%m-%dT%H:%M:%SZ'),
            natural_inflow_m3=inflow, rainfall_mm=h.rainfall_mm, poa_w_m2=h.poa_w_m2,
            temperature_c=h.air_temperature_c, wind_m_s=2.0, open_water_evap_mm=evaporation))
    return ctx, initial, rows


def _roll(ctx, rows, state, modes, fraction, first=0):
    """Run hours first.. with modes[i] for hour i; ctx is copied, so callers can branch from a shared prefix."""
    ctx, steps = deepcopy(ctx), []
    base = ctx['request']
    for i in range(first, len(rows)):
        mode = modes[i]
        ctx['request'] = base.model_copy(update={'dispatch_mode': mode, 'manual_pump_fraction': fraction if mode == 'manual' else None})
        record, state = step(ctx, i, rows[i], state)  # independently validates both reservoirs, transit and electricity
        steps.append(record)
    return steps, state


def _candidate(ctx, initial, rows, mode, fraction, objective):
    steps, state = _roll(ctx, rows, dict(initial), [mode] * len(rows), fraction)
    return _summary(ctx, rows, steps, state, objective, mode), steps


def _summary(ctx, rows, steps, state, objective, mode):
    total = lambda field: sum(s[field] for s in steps)
    essential_water = sum(s['supply'][k]['shortfall_m3'] for s in steps for k in ('environment', 'municipal'))
    essential_power = sum(s['load_unserved_w'][k] for s in steps
                          for k in ('residential', 'water_infrastructure', 'water_distribution_pumping', 'station_auxiliary'))
    all_water = sum(v['shortfall_m3'] for s in steps for v in s['supply'].values())
    all_power = sum(sum(s['load_unserved_w'].values()) for s in steps)
    spill = total('upper_spill_m3') + total('lower_spill_m3')
    net = total('export_w') - total('import_w')  # one-hour intervals: W sums are Wh
    target = ctx['case']['seasonal_upper_target_m3'][require_hour_utc(rows[-1]['timestamp_utc']).month - 1]
    preference = {'water_security': -state['upper_m3'] / ctx['case']['upper']['full_storage_m3'],
        'grid_exchange': -net / (24 * ctx['case']['grid']['import_limit_w']),
        'balanced': abs(state['upper_m3'] - target) / ctx['case']['upper']['full_storage_m3']
            + total('import_w') / (24 * ctx['case']['grid']['import_limit_w'])}[objective]
    # Round numerical noise only in ranking, never in physical results.
    score = [round(x, 6) for x in (essential_water, essential_power, all_water, all_power, spill, preference)]
    validation = {'passed': True, 'max_abs_residual': {k: max(abs(s[k]) for s in steps) for k in RESIDUALS}}
    summary = dict(dispatch_mode=mode, feasible=True, rejection_reason=None, ranking_key=score,
        upper_storage_end_m3=state['upper_m3'], lower_storage_end_m3=state['lower_m3'],
        net_export_wh=net, pump_energy_wh=total('pump_power_w'), water_shortfall_m3=all_water,
        electricity_unserved_wh=all_power, spill_m3=spill, validation=validation)
    return summary


def _schedule(ctx, initial, rows, base_mode, base_summary, objective):
    """Hour by hour, keep the chosen prefix and try each automatic mode for this hour, finishing with the base mode.

    Choosing the base mode reproduces the incumbent rollout, so the ranking key never gets worse than the best
    fixed mode. Ties keep the incumbent choice. Advisory only.
    """
    modes, prefix, state = [base_mode] * len(rows), [], dict(initial)
    best = base_summary['ranking_key']
    for h in range(len(rows)):
        choice = modes[h]
        for mode in AUTOMATIC:
            if mode == modes[h]:
                continue
            trial = modes[:h] + [mode] + [base_mode] * (len(rows) - h - 1)
            try:
                tail, end = _roll(ctx, rows, dict(state), trial, None, first=h)
            except SimulationValidationError:
                continue
            key = _summary(ctx, rows, prefix + tail, end, objective, mode)['ranking_key']
            if key < best:
                best, choice = key, mode
        modes[h] = choice
        done, state = _roll(ctx, rows[:h + 1], state, modes, None, first=h)  # commit this hour only
        prefix += done
    summary = _summary(ctx, rows, prefix, state, objective, 'hybrid')
    summary.pop('dispatch_mode')
    return dict(hourly_modes=modes, base_mode=base_mode, changed_hours=sum(m != base_mode for m in modes),
                requires_human_approval=True, executable=False, **summary), prefix


def forecast(request):
    req = request if isinstance(request, ForecastInput) else ForecastInput.model_validate(request)
    ctx, initial, rows = _prepare(req)
    modes = ['water_priority', 'grid_priority', 'hybrid'] + (['manual'] if req.dispatch_mode == 'manual' else [])
    summaries, traces = [], {}
    for mode in modes:
        try:
            summary, trace = _candidate(ctx, initial, rows, mode, req.manual_pump_fraction, req.objective)
            summaries.append(summary)
            traces[mode] = trace
        except SimulationValidationError:
            summaries.append(dict(dispatch_mode=mode, feasible=False, rejection_reason='engineering_validation_failed',
                ranking_key=None, upper_storage_end_m3=None, lower_storage_end_m3=None, net_export_wh=None,
                pump_energy_wh=None, water_shortfall_m3=None, electricity_unserved_wh=None, spill_m3=None, validation=None))
    if req.dispatch_mode not in traces:
        raise SimulationValidationError('Requested forecast mode failed engineering validation', {})
    eligible = [s for s in summaries if s['feasible']]
    recommended = min(eligible, key=lambda s: s['ranking_key'])
    schedule = None
    if recommended['dispatch_mode'] in AUTOMATIC:
        schedule, _ = _schedule(ctx, initial, rows, recommended['dispatch_mode'], recommended, req.objective)
    steps = traces[req.dispatch_mode]
    points = [dict(timestamp_utc=s['timestamp_utc'], interval_end_utc=s['interval_end_utc'],
        upper_storage_m3=s['upper_storage_end_m3'], lower_storage_m3=s['lower_storage_end_m3'],
        inflow_m3_s=s['natural_inflow_m3'] / 3600, hydro_generation_w=s['hydro_power_w'],
        solar_generation_w=s['solar_ac_w'], electricity_demand_w=sum(s['load_demand_w'].values()),
        water_demand_m3_s=sum(v['target_delivery_m3'] for v in s['supply'].values()) / 3600,
        pump_power_w=s['pump_power_w']) for s in steps]
    inputs_hash = canonical_sha256(req.model_dump(mode='json'))
    code_hash = canonical_sha256({'engine': _code_hash(), 'forecast': Path(__file__).read_text(encoding='utf-8'),
        'config': read_config('manifest.json')['files']})
    return dict(schema_version='1.0.0', forecast_id=str(uuid5(RUN_NAMESPACE, f'{VERSION}/{inputs_hash}/{code_hash}')),
        simulation_run_id=str(req.simulation_run_id), scenario_id=req.scenario_id, as_of_step=req.as_of_step,
        issued_at_utc=req.history[-1].interval_end_utc, history_start_utc=req.history[0].timestamp_utc,
        horizon_hours=24, model_version=VERSION, input_sha256=inputs_hash, code_sha256=code_hash,
        provenance='calculated', synthetic=True, data_basis='synthetic_simulation_history',
        dispatch_mode=req.dispatch_mode, manual_pump_fraction=req.manual_pump_fraction,
        points=points, steps=steps, candidates=summaries, initial_state=initial,
        validation=next(s['validation'] for s in summaries if s['dispatch_mode'] == req.dispatch_mode),
        solvers={'electrical': steps[0]['electrical_solver'], 'water_network': water.SOLVER},
        recommendation=dict(dispatch_mode=recommended['dispatch_mode'], objective=req.objective,
            requires_human_approval=True, executable=False,
            ranking_order=['essential_water_shortfall_m3', 'essential_electricity_unserved_wh', 'total_water_shortfall_m3',
                'total_electricity_unserved_wh', 'total_spill_m3', 'objective_penalty'],
            rationale='Lowest lexicographic shortage/spill/objective score among validated fixed modes under identical forecast inputs.'),
        schedule=schedule,
        limitations=LIMITATIONS)
