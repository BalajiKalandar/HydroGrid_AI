"""Integrated hourly engine for HG-001 (spec 04), M2 rule-based dispatch.

Each step reads an immutable start state, evaluates phase physics, applies the shared controller
(safety thresholds and physical limits) and commits exactly one new state. Delayed transfers use an
explicit transit ledger: pumped water reaches the upper reservoir, and turbine/spill water the lower
reservoir, at the next step. Water and electricity balances are validated independently every step;
a failed check raises instead of returning a result. AI never changes state.
"""
import hashlib
from datetime import timedelta
from pathlib import Path
from uuid import UUID, uuid5
from ..config import load_case, read_config, canonical_sha256
from ..contracts import RunRequest
from ..phases.watershed import reservoir as p1
from ..phases.energy import generation as p2
from ..phases.energy.generation import solve_increasing
from ..phases.energy.allocation import allocate
from ..phases.grid import network as p3
from ..phases.grid import acflow
from ..phases.water import network as p4
from ..phases.water import hydraulics
from ..phases.water import pumping as p4pump
from ..phases.water import storage as p4tank
from .inputs import YEAR_START, window
from .mapping import interval_end
from .settings import PhysicalEvent, dispatch_settings, scenarios, require_hour_utc
from .validation import validate_step, SimulationValidationError

ENGINE_VERSION = 'HG001-engine-m2-1.2.0-dr002'
# Plant-side loads on the 11 kV bus BUS001 (the UI single-line diagram uses the same list).
PLANT_11KV_LOADS = ('return_pump', 'water_infrastructure', 'water_distribution_pumping', 'irrigation_pumping', 'station_auxiliary')
RUN_NAMESPACE = UUID('7760d429-7d92-5ab8-b5b6-e4d56987625f')
FORCING_REF = 'HG001-forcing-2025-normal'
LIMITATIONS = [
    'Synthetic fictional case; no calibration to real measurements and no real-world accuracy claimed.',
    'Electrical network: simplified active-power balance with a 2% loss surrogate, not an AC load flow; voltages and reactive power not computed.',
    'Distribution and irrigation pumping power from dynamic lift (DR-001): radial Hazen-Williams mains, provisional pipe sizes and residual '
    'pressures, 75% provisional efficiency. Service-tank storage (DR-002, provisional) bridges pumping-power shortfalls down to a 20% '
    'reserve and is refilled with leftover pumping power; tanks are aggregated per service and water quality is not modelled. '
    'Treatment and auxiliary load (water_infrastructure) follows a daily profile, not the treated flow.',
    'Water network: simplified mass balance, not a WNTR/EPANET pressure solution; service tanks and pressures not simulated.',
    'Rule-based dispatch; 24 h forecast lookahead and candidate optimisation deferred.',
    'Head evaluated at start of step (explicit); hourly storage change moves head by centimetres.',
    'Return-pump power is capped at current floating-PV output and import headroom (provisional dispatch policy); the bus is fungible, so local load may be imported meanwhile.',
    'Recycled-energy attribution assumes proportional mixing in the upper reservoir.',
    'Lower reservoir flood/crest unresolved; overflow above full storage goes to an explicit downstream sink.',
]
HYDRAULIC_LIMITATIONS = [
    'Hydraulic network (opt-in) verifies the committed simplified supply with a steady-state WNTR solve per hour on a '
    'provisional representative network; diameters, roughness, tank levels, pressure zones and residual pressures are '
    'screening assumptions, not designed or approved values.',
    'Hydraulic breaches and differences from the engine pumping power are reported per step, not corrected: the supply '
    'ledger and the engine pumping load are authoritative. Tank level dynamics, transients, water quality and wastewater '
    'hydraulics are not simulated.',
]
AC_LIMITATIONS = [
    'AC load flow (opt-in) verifies the committed simplified dispatch on a provisional representative network; '
    'impedances, transformer losses, power factors and the load split are screening assumptions, not approved values.',
    'AC constraint breaches are reported per step, not corrected: there is no AC re-dispatch, and the energy ledger '
    'remains the simplified balance. Ideal external grid at GRD001; no islanding, harmonics, protection or dynamics.',
]


def run_limitations(ac: bool, hydraulic: bool) -> list[str]:
    """R7: base limitations, with the network wording matched to the verification the run requested."""
    out = list(LIMITATIONS)
    if ac:
        out[1] = ('Electrical network: the energy ledger is a simplified active-power balance with a 2% loss surrogate; '
                  'an AC load flow verified each committed step (voltages, reactive power and branch loading reported, not re-dispatched).')
    if hydraulic:
        out[3] = ('Water network: the supply ledger is a simplified mass balance; a steady-state WNTR solve verified each '
                  'committed hour (pressures and velocities reported, not corrected); tank dynamics not simulated.')
    return out + (AC_LIMITATIONS if ac else []) + (HYDRAULIC_LIMITATIONS if hydraulic else [])

def _code_hash():
    root = Path(__file__).resolve().parents[1]
    files = sorted(root.glob('simulation/*.py')) + sorted(root.glob('phases/**/*.py')) + [root / 'forcing.py']
    h = hashlib.sha256()
    for p in files:
        h.update(p.relative_to(root).as_posix().encode())
        h.update(p.read_bytes().replace(b'\r\n', b'\n'))
    return h.hexdigest()


def _context(req, scenario=None):
    case = load_case()
    settings = dispatch_settings()
    scenario = scenario or scenarios()[req.scenario_id]
    if scenario.scenario_id != req.scenario_id:
        raise ValueError('Scenario definition does not match request scenario_id')
    if req.extra_events:
        extra = [PhysicalEvent.model_validate(e) for e in req.extra_events]
        for e in extra:
            for f in scenario.physical_events:
                if (f.event_type, f.target_asset_code) == (e.event_type, e.target_asset_code) and \
                        f.start_offset_h < e.start_offset_h + e.duration_h and e.start_offset_h < f.start_offset_h + f.duration_h:
                    raise ValueError(f'Custom {e.event_type} on {e.target_asset_code} overlaps the scenario\'s own event')
        scenario = scenario.model_copy(update={'physical_events': [*scenario.physical_events, *extra],
                                               'name': f'{scenario.name} + {len(extra)} custom event{"s" if len(extra) > 1 else ""}'})
    dt = case['step_seconds']
    rho, g = case['water_density_kg_m3'], case['gravity_m_s2']
    w = case['water']
    water_network = read_config('config/water_network.json')
    pumping = p4pump.PumpingModel(water_network, case['provisional']['distribution_efficiency'], rho, g)
    ac = acflow.AcNetwork(read_config('config/electrical_network.json'), case['grid']) if req.ac_load_flow else None
    hyd = hydraulics.HydraulicNetwork(water_network, w, case['provisional'], rho, g) if req.hydraulic_network else None
    return {'case': case, 'settings': settings, 'scenario': scenario, 'request': req, 'dt': dt, 'rho': rho, 'g': g,
            'demand': read_config('config/demand.json')['categories'], 'pumping': pumping, 'ac': ac, 'hyd': hyd,
            'storage': water_network.get('service_storage')}


def _availability(ctx, step):
    case, scenario = ctx['case'], ctx['scenario']
    events = [e for e in scenario.physical_events if e.active(step)]
    unit = lambda e: int(e.target_asset_code[-3:]) - 1
    tripped_t = {unit(e) for e in events if e.event_type == 'turbine_trip'}
    tripped_p = {unit(e) for e in events if e.event_type == 'pump_trip'}
    return {
        'events': [e.model_dump() for e in events],
        'turbines': [i for i in range(int(case['hydro']['unit_count'])) if i not in tripped_t],
        'pumps': [i for i in range(int(case['pump']['unit_count'])) if i not in tripped_p],
        'grid_outage': any(e.event_type == 'grid_outage' for e in events),
        'distribution_transformers': int(case['grid']['distribution_transformer_count'])
        - len({e.target_asset_code for e in events if e.event_type == 'transformer_outage'}),
        'leak_m3_s': sum(e.parameters['leak_m3_s'] for e in events if e.event_type == 'pipeline_leak'),
    }


def _loads(ctx, row, hour_ist):
    """Profiled loads. water_infrastructure is treatment and auxiliaries only (DR-001); pumping is added from the lift."""
    case, settings, demand = ctx['case'], ctx['settings'], ctx['demand']
    overrides = ctx['scenario'].demand_overrides
    multiplier = overrides.electrical_load_multiplier if overrides.electrical_load_multiplier and int(hour_ist) in overrides.multiplier_hours_ist else 1.0
    loads = {}
    t = require_hour_utc(row['timestamp_utc'])
    for cat in ('residential', 'commercial', 'industrial', 'agricultural', 'station_auxiliary', 'water_infrastructure'):
        spec = demand[cat]
        if spec.get('series_w'):  # uploaded full-year hourly demand (project bundles)
            value = spec['series_w'][int((t - YEAR_START).total_seconds() // 3600)]
        elif spec.get('profile_utc_hour_w'):  # uploaded design-day profile, by UTC hour
            value = spec['profile_utc_hour_w'][t.hour]
        else:
            value = p3.profile_w(spec, hour_ist, settings['demand_peak_hour_ist'][cat])
        loads[cat] = value * multiplier if cat in p3.CONSUMER_CATEGORIES else value
    return loads, multiplier


def step(ctx, k, row, state):
    """Evaluate one hour from an immutable start state; return (record, next_state)."""
    case, settings, req, dt, rho, g = ctx['case'], ctx['settings'], ctx['request'], ctx['dt'], ctx['rho'], ctx['g']
    u, lw, prov, w = case['upper'], case['lower'], case['provisional'], case['water']
    t = require_hour_utc(row['timestamp_utc'])
    hour_ist = (t.hour + 6.0) % 24  # interval midpoint in IST (UTC+5:30)
    av = _availability(ctx, k)
    reasons, flags = [], []

    U, L = state['upper_m3'], state['lower_m3']
    arrival_u, arrival_l = state['transit_to_upper_m3'], state['transit_to_lower_m3']
    gross_head = p1.stage_m(U, u) - p1.stage_m(L, lw)

    # Phase 1: non-discretionary fluxes and next-step arrivals.
    fu = p1.surface_fluxes(U, u, rain_mm=row['rainfall_mm'], evaporation_mm=row['open_water_evap_mm'],
                           seepage_fraction_per_day=prov['upper_seepage_fraction_per_day'],
                           exposed_runoff_fraction=prov['exposed_basin_runoff_fraction'], dt_s=dt,
                           evaporation_reduction_area_m2=case['solar']['planning_area_m2'] * case['solar']['covered_evaporation_reduction_fraction'])
    fl = p1.surface_fluxes(L, lw, rain_mm=row['rainfall_mm'], evaporation_mm=row['open_water_evap_mm'],
                           seepage_fraction_per_day=prov['lower_seepage_fraction_per_day'],
                           exposed_runoff_fraction=prov['exposed_basin_runoff_fraction'], dt_s=dt)
    natural = row['natural_inflow_m3']
    local_lower = 0.0  # lower local land catchment is zero until delineated (provisional)
    upper_pre = U + natural + fu['direct_rain_m3'] + fu['exposed_runoff_m3'] + arrival_u - fu['evaporation_m3'] - fu['seepage_m3']
    lower_pre = L + arrival_l + fl['direct_rain_m3'] + fl['exposed_runoff_m3'] + local_lower - fl['evaporation_m3'] - fl['seepage_m3']

    # Phase 4: supply has priority over pumping and does not depend on dispatch mode.
    essential_only = lower_pre <= lw['normal_min_m3']
    if essential_only:
        reasons.append('lower_low_essential_supply_only')
    reqs = p4.requirements(w, dt, av['leak_m3_s'])
    supply_requested, water_fractions = p4.allocate_supply(lower_pre - lw['min_storage_m3'], reqs, essential_only)
    # DR-002: service tanks; refill towards target is requested on top of demand and served last.
    store = ctx['storage']
    by_cat = {r['category']: r for r in reqs}
    tanks = ({svc: state.get(f'tank_{svc}_m3', lvl) for svc, lvl in p4tank.initial_levels(store).items()} if store else {})
    refill_requested = (p4tank.refill_requests(store, tanks, by_cat, supply_requested,
                                               lower_pre - lw['min_storage_m3'] - sum(v['withdrawal_m3'] for v in supply_requested.values()))
                        if store else {})
    demand_supply = supply_requested
    supply_requested = p4tank.with_refill(supply_requested, refill_requested, by_cat) if store else supply_requested
    requested_withdrawal = sum(v['withdrawal_m3'] for v in supply_requested.values())
    if av['leak_m3_s'] > 0:
        reasons.append('pipeline_leak_active')
    # DR-001: distribution and irrigation pumping power from the dynamic lift (lower stage at step start).
    lower_stage = p1.stage_m(lower_pre, lw)
    pumping_requested = p4pump.PumpingModel.totals(ctx['pumping'].stages(p4pump.flows_m3_s(supply_requested, dt), lower_stage))

    # Phase 3: loads; Phase 2: generation and allocation.
    loads, multiplier = _loads(ctx, row, hour_ist)
    loads.update(pumping_requested)
    local_load = sum(loads.values())
    keep = 1 - prov['electrical_loss_fraction']
    blocks = 0 if av['grid_outage'] else int(case['solar']['block_count'])
    solar = p2.solar_output(row['poa_w_m2'], row['temperature_c'], row['wind_m_s'], case['solar'], blocks,
                            prov['solar_nonthermal_loss_fraction'])
    grid = case['grid']
    import_limit = 0.0 if av['grid_outage'] else grid['import_limit_w']
    export_limit = 0.0 if av['grid_outage'] else grid['export_limit_w']
    alloc = allocate(req.dispatch_mode, local_load_w=local_load, solar_w=solar['ac_w'],
                     upper_m3=upper_pre, lower_m3=lower_pre, seasonal_target_m3=case['seasonal_upper_target_m3'][t.month - 1],
                     case=case, settings=settings, loss_fraction=prov['electrical_loss_fraction'],
                     import_limit_w=import_limit, export_limit_w=export_limit, manual_pump_fraction=req.manual_pump_fraction)
    reasons += alloc['reasons']
    if av['grid_outage']:
        reasons.append('grid_outage_safe_shutdown_no_islanding')
        hydro = {'flow_m3_s': 0.0, 'unit_flow_m3_s': 0.0, 'power_w': 0.0, 'units_running': [], 'net_head_m': None, 'reasons': []}
    else:
        hydro = p2.hydro_dispatch(alloc['hydro_target_w'], gross_head, av['turbines'], max(0.0, upper_pre - u['min_storage_m3']),
                                  dt, case['hydro'], rho, g)
    reasons += hydro['reasons']
    turbine_m3 = hydro['flow_m3_s'] * dt
    upper_after = upper_pre - turbine_m3
    spill_u = max(0.0, upper_after - u['full_storage_m3'])
    upper_end = upper_after - spill_u
    if spill_u > 0:
        reasons.append('upper_spill_to_lower_via_transit')

    # Phase 4 pumping: bounded by lower water above minimum after supply and by upper pumping cutoff.
    pump_limit = 0.0 if av['grid_outage'] else alloc['pump_request_w']
    if lower_pre <= lw['normal_min_m3'] and pump_limit > 0:
        pump_limit = 0.0
        reasons.append('pumping_stopped_lower_low')
    pump_volume_cap = min(max(0.0, lower_pre - lw['min_storage_m3'] - requested_withdrawal), max(0.0, u['pumping_cutoff_m3'] - upper_end))
    pump = p4.pump_dispatch(pump_limit, gross_head, av['pumps'], pump_volume_cap, dt, case['pump'], rho, g)
    reasons += pump['reasons']
    pump_m3 = pump['flow_m3_s'] * dt

    # Phase 3 balance with the committed setpoints.
    consumer_capacity = av['distribution_transformers'] * grid['distribution_transformer_va'] * grid['power_factor_target'] * grid['loading_limit_fraction']
    bal = p3.balance(solar_w=solar['ac_w'], hydro_w=hydro['power_w'], loads_w={'return_pump': pump['power_w'], **loads},
                     shed_order=settings['load_shed_order'],
                     import_limit_w=import_limit, export_limit_w=export_limit,
                     loss_fraction=prov['electrical_loss_fraction'], consumer_capacity_w=consumer_capacity)
    if bal['transformer_unserved_w'] > 0:
        reasons.append('distribution_transformer_capacity_load_shed')
    consumer_served = sum(bal['served_w'][c] for c in p3.CONSUMER_CATEGORIES)
    dist_loading = consumer_served / (av['distribution_transformers'] * grid['distribution_transformer_va'] * grid['power_factor_target']) if av['distribution_transformers'] else 0.0
    # R8: the main transformer carries the 11 -> 33 kV transfer (generation used minus plant-side 11 kV loads served),
    # not the PCC exchange; consumers are fed from the 33 kV bus.
    plant_11kv_served = sum(bal['served_w'].get(c, 0.0) for c in PLANT_11KV_LOADS)
    main_transfer_w = abs(bal['generation_used_w'] - plant_11kv_served)
    main_loading = main_transfer_w / (grid['main_transformer_va'] * grid['power_factor_target'])
    if max(dist_loading, main_loading) >= grid['loading_warning_fraction']:
        reasons.append('transformer_loading_warning_at_or_above_80_percent')
    if sum(bal['unserved_w'].values()) > 1e-6:
        reasons.append('unserved_electrical_load_recorded')
    if bal['curtailed_solar_w'] > 1e-6:
        reasons.append('solar_curtailed_export_limit')
    if bal['curtailed_hydro_w'] > 1e-6:
        flags.append('hydro_energy_curtailed_water_released')
    if hydro['power_w'] > 0 and pump['power_w'] > 0:
        flags.append('simultaneous_hydro_and_pump')

    # E1 (DR-001): pumped deliveries limited to the pumping power served in this step, in water priority order.
    served_pumping = {cat: bal['served_w'][cat] for cat in p4pump.LOADS}
    released = {svc: 0.0 for svc in tanks}
    refilled = dict(refill_requested)
    if all(served_pumping[c] >= pumping_requested[c] for c in p4pump.LOADS):
        supply, fractions = supply_requested, water_fractions
    else:
        fractions, _ = ctx['pumping'].limit_to_power(reqs, water_fractions, served_pumping, dt, lower_stage, p4.service)
        supply = {r['category']: demand_supply[r['category']] if fractions[r['category']] == water_fractions[r['category']]
                  else p4.finish(r, p4.service(r, fractions[r['category']])) for r in reqs}
        if any(fractions[c] < water_fractions[c] for c in fractions):
            reasons.append('water_delivery_limited_by_pumping_power')
        if store:
            # DR-002: tanks release the treated volume pumping could not lift, down to the reserve (gravity, no power).
            for svc in p4tank.SERVICES:
                if fractions[svc] < water_fractions[svc]:
                    g_ = p4tank.group(store, svc)
                    supply[svc], released[svc] = p4tank.release(
                        by_cat[svc], supply[svc], demand_supply[svc], tanks[svc] - g_['capacity_m3'] * g_['reserve_fraction'],
                        p4.service, p4.finish, fractions[svc], water_fractions[svc])
            if any(v > 0 for v in released.values()):
                reasons.append('water_supplied_from_service_tanks')
            # Leftover water-distribution pumping power refills the tanks (served last).
            budget = served_pumping['water_distribution_pumping']
            power = lambda x: p4pump.PumpingModel.totals(ctx['pumping'].stages(p4pump.flows_m3_s(
                p4tank.with_refill(supply, {k: x * v for k, v in refill_requested.items()}, by_cat), dt), lower_stage))['water_distribution_pumping']
            x = solve_increasing(power, budget, 0.0, 1.0, tolerance=1e-12) if sum(refill_requested.values()) > 0 and power(0.0) < budget else 0.0
            refilled = {k: x * v for k, v in refill_requested.items()}
            supply = p4tank.with_refill(supply, refilled, by_cat)
    tanks_end = {svc: tanks[svc] + refilled.get(svc, 0.0) - released[svc] for svc in tanks}
    if store and any(tanks_end[svc] <= p4tank.group(store, svc)['capacity_m3'] * p4tank.group(store, svc)['reserve_fraction'] + 1e-6
                     and released[svc] > 0 for svc in tanks):
        reasons.append('service_tank_reserve_reached')
    stages = ctx['pumping'].stages(p4pump.flows_m3_s(supply, dt), lower_stage)
    pumping_used = p4pump.PumpingModel.totals(stages)
    withdrawal = sum(v['withdrawal_m3'] for v in supply.values())
    if any(v['shortfall_m3'] > 1e-9 for v in supply.values()):
        reasons.append('water_supply_shortfall_recorded')
    lower_after = lower_pre - withdrawal - pump_m3
    spill_l = max(0.0, lower_after - lw['full_storage_m3'])
    lower_end = lower_after - spill_l
    if spill_l > 0:
        reasons.append('lower_overflow_to_downstream_sink')

    ac = _ac_verify(ctx, k, av, bal, hydro, solar, import_limit, export_limit)
    if ac and ac['violations']:
        reasons.append('ac_constraint_violation_reported')
    if ac and ac['warnings']:
        reasons.append('ac_branch_loading_warning_at_or_above_80_percent')
    hyd = _hydraulic_verify(ctx, k, av, supply, bal, lower_stage, pumping_used)
    if hyd and hyd['violations']:
        reasons.append('hydraulic_constraint_violation_reported')
    if hyd and hyd['warnings']:
        reasons.append('hydraulic_velocity_warning')

    # Recycled-water attribution (proportional mixing, explicit model).
    pool = state['upper_recycled_m3'] + arrival_u
    share = min(1.0, pool / (U + arrival_u)) if U + arrival_u > 0 else 0.0
    upper_out = turbine_m3 + spill_u + fu['evaporation_m3'] + fu['seepage_m3']
    recycled_end = max(0.0, min(upper_end, pool - share * upper_out))
    hydro_delivered_w = hydro['power_w'] - bal['curtailed_hydro_w']

    next_state = {'upper_m3': upper_end, 'lower_m3': lower_end, 'upper_recycled_m3': recycled_end,
                  'transit_to_upper_m3': pump_m3, 'transit_to_lower_m3': turbine_m3 + spill_u,
                  **{f'tank_{svc}_m3': v for svc, v in tanks_end.items()}}
    n_t, n_p, n_b = int(case['hydro']['unit_count']), int(case['pump']['unit_count']), int(case['solar']['block_count'])
    upper_in = natural + fu['direct_rain_m3'] + fu['exposed_runoff_m3'] + arrival_u
    upper_outflow = turbine_m3 + spill_u + fu['evaporation_m3'] + fu['seepage_m3']
    lower_in = arrival_l + fl['direct_rain_m3'] + fl['exposed_runoff_m3'] + local_lower
    lower_outflow = withdrawal + pump_m3 + spill_l + fl['evaporation_m3'] + fl['seepage_m3']
    external_in = natural + fu['direct_rain_m3'] + fu['exposed_runoff_m3'] + fl['direct_rain_m3'] + fl['exposed_runoff_m3'] + local_lower
    external_out = fu['evaporation_m3'] + fu['seepage_m3'] + fl['evaporation_m3'] + fl['seepage_m3'] + withdrawal + spill_l
    stores_start = U + L + arrival_u + arrival_l
    stores_end = upper_end + lower_end + next_state['transit_to_upper_m3'] + next_state['transit_to_lower_m3']
    ledger = sum(v['delivered_m3'] + v['treatment_reject_m3'] + v['distribution_loss_m3'] + v['leakage_m3'] for v in supply.values())
    tank_change = sum(refilled.values()) - sum(released.values())
    record = {
        'step_index': k, 'timestamp_utc': row['timestamp_utc'], 'interval_end_utc': interval_end(row['timestamp_utc'], dt),
        'hour_ist': hour_ist, 'active_events': av['events'], 'reasons': sorted(set(reasons)), 'flags': sorted(set(flags)),
        # Forcing
        'rainfall_mm': row['rainfall_mm'], 'poa_w_m2': row['poa_w_m2'], 'air_temperature_c': row['temperature_c'],
        # Phase 1 water (m3 per interval; storages are boundary states)
        'upper_storage_start_m3': U, 'upper_storage_end_m3': upper_end, 'upper_level_end_m': p1.stage_m(upper_end, u),
        'lower_storage_start_m3': L, 'lower_storage_end_m3': lower_end, 'lower_level_end_m': p1.stage_m(lower_end, lw),
        'gross_head_m': gross_head, 'natural_inflow_m3': natural,
        'upper_direct_rain_m3': fu['direct_rain_m3'], 'upper_exposed_runoff_m3': fu['exposed_runoff_m3'],
        'upper_evaporation_m3': fu['evaporation_m3'], 'upper_seepage_m3': fu['seepage_m3'],
        'pump_return_arrival_m3': arrival_u, 'turbine_release_m3': turbine_m3, 'upper_spill_m3': spill_u,
        'lower_arrival_m3': arrival_l, 'lower_direct_rain_m3': fl['direct_rain_m3'], 'lower_exposed_runoff_m3': fl['exposed_runoff_m3'],
        'lower_local_inflow_m3': local_lower, 'lower_evaporation_m3': fl['evaporation_m3'], 'lower_seepage_m3': fl['seepage_m3'],
        'supply_withdrawal_m3': withdrawal, 'pump_withdrawal_m3': pump_m3, 'lower_spill_m3': spill_l,
        'transit_to_upper_end_m3': next_state['transit_to_upper_m3'], 'transit_to_lower_end_m3': next_state['transit_to_lower_m3'],
        'upper_recycled_end_m3': recycled_end, 'recycled_share': share,
        # Phase 4 water service
        'supply': supply, 'wastewater': p4.wastewater(supply, w, dt),
        # DR-001: pumping power actually used to move the delivered water (W). distribution_pumping_w is the
        # total of both categories (kept for compatibility); return pumping is pump_power_w.
        'distribution_pumping_w': sum(pumping_used.values()),
        'water_distribution_pumping_w': pumping_used['water_distribution_pumping'],
        'irrigation_pumping_w': pumping_used['irrigation_pumping'],
        'pumping_lower_stage_m': lower_stage,
        'pumping_stages': stages,
        # DR-002 service tanks (aggregate per service; m3 of treated water)
        'service_storage': {svc: {'start_m3': tanks[svc], 'end_m3': tanks_end[svc], 'release_m3': released[svc],
                                  'refill_m3': refilled.get(svc, 0.0), 'capacity_m3': p4tank.group(store, svc)['capacity_m3'],
                                  'reserve_m3': p4tank.group(store, svc)['capacity_m3'] * p4tank.group(store, svc)['reserve_fraction']}
                            for svc in tanks},
        # Phase 2 generation
        'hydro_flow_m3_s': hydro['flow_m3_s'], 'hydro_net_head_m': hydro['net_head_m'], 'hydro_power_w': hydro['power_w'],
        'hydro_unit_status': ['running' if i in hydro['units_running'] else ('faulted' if i not in av['turbines'] else 'standby') for i in range(n_t)],
        'hydro_unit_flow_m3_s': [hydro['unit_flow_m3_s'] if i in hydro['units_running'] else 0.0 for i in range(n_t)],
        'hydro_unit_power_w': [hydro['power_w'] / len(hydro['units_running']) if i in hydro['units_running'] else 0.0 for i in range(n_t)],
        'hydro_recycled_power_w': share * hydro_delivered_w, 'hydro_primary_power_w': (1 - share) * hydro_delivered_w,
        'solar_dc_w': solar['dc_w'], 'solar_ac_w': solar['ac_w'], 'solar_clipped_w': solar['clipped_w'],
        'solar_cell_temperature_c': solar['cell_temperature_c'],
        'solar_block_ac_w': [solar['ac_w'] / blocks if blocks else 0.0] * n_b,
        # Phase 4 return pumping
        'pump_flow_m3_s': pump['flow_m3_s'], 'pump_head_m': pump['head_m'], 'pump_power_w': pump['power_w'],
        'pump_request_w': alloc['pump_request_w'], 'storage_position': alloc['storage_position'],
        'pump_unit_status': ['running' if i in pump['units_running'] else ('faulted' if i not in av['pumps'] else 'standby') for i in range(n_p)],
        'pump_unit_power_w': [pump['power_w'] / len(pump['units_running']) if i in pump['units_running'] else 0.0 for i in range(n_p)],
        'pump_unit_flow_m3_s': [pump['flow_m3_s'] / len(pump['units_running']) if i in pump['units_running'] else 0.0 for i in range(n_p)],
        # Phase 3 electricity (W, mean over interval; Wh = W x 1 h)
        'electrical_solver': bal['solver'], 'load_multiplier': multiplier,
        'load_demand_w': {'return_pump': pump['power_w'], **loads}, 'load_served_w': bal['served_w'], 'load_unserved_w': bal['unserved_w'],
        'import_w': bal['import_w'], 'export_w': bal['export_w'], 'losses_w': bal['losses_w'],
        'curtailed_solar_w': bal['curtailed_solar_w'], 'curtailed_hydro_w': bal['curtailed_hydro_w'],
        'generation_used_w': bal['generation_used_w'],
        'main_transformer_loading_fraction': main_loading,
        'distribution_transformers_available': av['distribution_transformers'],
        'distribution_transformer_loading_fraction': dist_loading,
        'transformer_unserved_w': bal['transformer_unserved_w'],
        # Independent residuals
        'residual_upper_m3': (upper_end - U) - (upper_in - upper_outflow),
        'residual_lower_m3': (lower_end - L) - (lower_in - lower_outflow),
        'residual_system_m3': (stores_end - stores_start) - (external_in - external_out),
        'residual_supply_ledger_m3': withdrawal - (ledger + tank_change),
        'residual_electricity_w': bal['residual_w'],
        # Served electrical pumping power minus power used by the delivered water (E1 coupling); ~0.
        'residual_pumping_power_w': sum(served_pumping.values()) - sum(pumping_used.values()),
    }
    if ac:
        record['ac'] = ac
    if hyd:
        record['hydraulic'] = hyd
    validate_step(record, case, upper_pre, lower_pre)
    return record, next_state


def _ac_verify(ctx, k, av, bal, hydro, solar, import_limit, export_limit):
    """Solve the AC network for the committed setpoints (opt-in). Never changes the dispatch; never falls back."""
    if ctx['ac'] is None:
        return None
    prov = ctx['case']['provisional']
    try:
        ac = ctx['ac'].solve(
            served_w=bal['served_w'], hydro_w=hydro['power_w'] - bal['curtailed_hydro_w'],
            solar_w=solar['ac_w'] - bal['curtailed_solar_w'], grid_outage=av['grid_outage'],
            transformers_out={e['target_asset_code'] for e in av['events'] if e['event_type'] == 'transformer_outage'},
            import_limit_w=import_limit, export_limit_w=export_limit, simplified_import_w=bal['import_w'],
            simplified_export_w=bal['export_w'], simplified_losses_w=bal['losses_w'])
    except acflow.AcLoadFlowNotConverged as error:
        raise SimulationValidationError(str(error), {'reason': 'ac_load_flow_not_converged', 'step_index': k}) from error
    tol = ctx['ac'].cfg.solver
    if abs(ac['residual_active_w']) > tol.active_residual_tolerance_w or abs(ac['residual_reactive_var']) > tol.reactive_residual_tolerance_var:
        raise SimulationValidationError('AC power balance residual exceeds tolerance',
                                        {'reason': 'ac_residual', 'step_index': k, 'residual_active_w': ac['residual_active_w'],
                                         'residual_reactive_var': ac['residual_reactive_var']})
    return ac


def _hydraulic_verify(ctx, k, av, supply, bal, lower_stage_m, pumping_used):
    """Solve the hydraulic network for the committed supply (opt-in). Never changes the supply; never falls back."""
    if ctx['hyd'] is None:
        return None
    dt = ctx['dt']
    leak_events = {e['target_asset_code'].removeprefix('HG001-P4-'): e['parameters']['leak_m3_s']
                   for e in av['events'] if e['event_type'] == 'pipeline_leak'}
    total = sum(leak_events.values())
    actual = supply['municipal']['leakage_m3'] / dt  # leak scales with the served fraction in the ledger
    leaks = {node: actual * q / total for node, q in leak_events.items()} if total > 0 else {}
    try:
        hyd = ctx['hyd'].solve(supply=supply, dt_s=dt, lower_stage_m=lower_stage_m, leaks_m3_s=leaks,
                               engine_pumping_w=pumping_used,
                               served_pumping_w={c: bal['served_w'][c] for c in p4pump.LOADS})
    except hydraulics.HydraulicsNotConverged as error:
        raise SimulationValidationError(str(error), {'reason': 'hydraulic_not_converged', 'step_index': k}) from error
    tol = ctx['hyd'].cfg.solver.continuity_tolerance_m3_s
    if hyd['continuity_residual_m3_s'] > tol:
        raise SimulationValidationError('Hydraulic node continuity residual exceeds tolerance',
                                        {'reason': 'hydraulic_residual', 'step_index': k,
                                         'continuity_residual_m3_s': hyd['continuity_residual_m3_s']})
    return hyd


def _hydraulic_summary(ctx, steps):
    hs = [s['hydraulic'] for s in steps]
    kinds = {}
    for h in hs:
        for v in h['violations']:
            kinds[v['kind']] = kinds.get(v['kind'], 0) + 1
    hours = ctx['dt'] / 3600
    pressures = [p for h in hs for p in (h['min_service_pressure_m'], h['max_service_pressure_m']) if p is not None]
    return {
        'solver': ctx['hyd'].label(), 'network_status': ctx['hyd'].cfg.status, 'steps_solved': len(hs),
        'steps_with_violations': sum(1 for h in hs if h['violations']),
        'steps_with_warnings': sum(1 for h in hs if h['warnings']),
        'violation_counts': dict(sorted(kinds.items())),
        'min_service_pressure_m': min(pressures, default=None), 'max_service_pressure_m': max(pressures, default=None),
        'max_velocity_m_s': max(h['max_velocity_m_s'] for h in hs),
        'max_required_lift_m': max(t['required_lift_m'] for h in hs for t in h['transmission'].values()),
        'hydraulic_pumping_wh': sum(h['pumping_power_w'] for h in hs) * hours,
        'engine_pumping_wh': sum(h['engine_pumping_power_w'] for h in hs) * hours,
        'max_abs_pumping_delta_vs_engine_w': max(abs(h['delta_vs_engine']['pumping_power_w']) for h in hs),
        'simplified_pumping_wh': sum(h['engine_pumping_power_w'] for h in hs) * hours,  # deprecated alias (DR-001)
        'service_delivered_delta_m3': sum(h['delta_vs_engine']['service_delivered_m3'] for h in hs),
        'leakage_delta_m3': sum(h['delta_vs_engine']['leakage_m3'] for h in hs),
        'max_continuity_residual_m3_s': max(h['continuity_residual_m3_s'] for h in hs),
    }


def _ac_summary(ctx, steps):
    acs = [s['ac'] for s in steps]
    solved = [a for a in acs if a['status'] == 'solved']
    kinds = {}
    for a in acs:
        for v in a['violations']:
            kinds[v['kind']] = kinds.get(v['kind'], 0) + 1
    hours = ctx['dt'] / 3600
    return {
        'solver': ctx['ac'].label(), 'network_status': ctx['ac'].cfg.status,
        'steps_solved': len(solved), 'steps_de_energised': len(acs) - len(solved),
        'steps_with_violations': sum(1 for a in acs if a['violations']),
        'steps_with_warnings': sum(1 for a in acs if a['warnings']),
        'violation_counts': dict(sorted(kinds.items())),
        'min_voltage_pu': min((a['min_voltage_pu'] for a in solved), default=None),
        'max_voltage_pu': max((a['max_voltage_pu'] for a in solved), default=None),
        'max_line_loading_fraction': max((max(a['line_loading_fraction'].values()) for a in solved), default=None),
        'max_transformer_loading_fraction': max((max(a['transformer_loading_fraction'].values()) for a in solved), default=None),
        'ac_losses_wh': sum(a['losses_w'] for a in acs) * hours,
        'simplified_losses_wh': sum(s['losses_w'] for s in steps) * hours,
        'ac_net_export_wh': sum(-a['pcc_active_w'] for a in acs) * hours,
        'max_abs_pcc_delta_vs_simplified_w': max(abs(a['delta_vs_simplified']['pcc_active_w']) for a in acs),
        'max_abs_residual_active_w': max(abs(a['residual_active_w']) for a in acs),
        'max_abs_residual_reactive_var': max(abs(a['residual_reactive_var']) for a in acs),
    }


def _summary(ctx, steps, initial, final):
    case, dt, rho, g = ctx['case'], ctx['dt'], ctx['rho'], ctx['g']
    wh = lambda key: sum(s[key] for s in steps) * dt / 3600
    m3 = lambda key: sum(s[key] for s in steps)
    unserved = {k: sum(s['load_unserved_w'][k] for s in steps) * dt / 3600 for k in steps[0]['load_unserved_w']}
    categories = steps[0]['supply'].keys()
    final_head = p1.stage_m(final['upper_m3'], case['upper']) - p1.stage_m(final['lower_m3'], case['lower'])
    h = case['hydro']
    recoverable = rho * g * max(0.0, final_head - h['loss_reference_m']) * h['turbine_efficiency'] * h['generator_efficiency'] / 3600
    pumped = m3('pump_withdrawal_m3')
    return {
        'energy_wh': {
            'hydro_generation': wh('hydro_power_w') - wh('curtailed_hydro_w'), 'hydro_primary': wh('hydro_primary_power_w'),
            'hydro_recycled': wh('hydro_recycled_power_w'), 'solar_generation': wh('solar_ac_w') - wh('curtailed_solar_w'),
            'solar_curtailed': wh('curtailed_solar_w'), 'hydro_curtailed': wh('curtailed_hydro_w'),
            'return_pump_consumption': wh('pump_power_w'), 'distribution_pumping': wh('distribution_pumping_w'),
            'water_distribution_pumping': wh('water_distribution_pumping_w'), 'irrigation_pumping': wh('irrigation_pumping_w'),
            'water_infrastructure_served': sum(s['load_served_w']['water_infrastructure'] for s in steps) * dt / 3600,
            'import': wh('import_w'), 'export': wh('export_w'), 'net_export': wh('export_w') - wh('import_w'),
            'network_losses': wh('losses_w'), 'unserved_total': sum(unserved.values()), 'unserved_by_category': unserved,
            'recoverable_from_pumped_water_estimate': pumped * recoverable,
        },
        'water_m3': {
            'natural_inflow': m3('natural_inflow_m3'), 'turbine_release': m3('turbine_release_m3'),
            'upper_spill': m3('upper_spill_m3'), 'lower_spill_downstream': m3('lower_spill_m3'),
            'pumped_from_lower': pumped, 'returned_to_upper': m3('pump_return_arrival_m3'),
            'in_transit_to_upper_at_end': final['transit_to_upper_m3'], 'in_transit_to_lower_at_end': final['transit_to_lower_m3'],
            'supply_withdrawal': m3('supply_withdrawal_m3'),
            'delivered': {c: sum(s['supply'][c]['delivered_m3'] for s in steps) for c in categories},
            'shortfall': {c: sum(s['supply'][c]['shortfall_m3'] for s in steps) for c in categories},
            'leakage': sum(s['supply']['municipal']['leakage_m3'] for s in steps),
        },
        'storage_m3': {'upper_initial': initial['upper_m3'], 'upper_final': final['upper_m3'],
                       'lower_initial': initial['lower_m3'], 'lower_final': final['lower_m3'],
                       'upper_recycled_final': final['upper_recycled_m3']},
        'steps_with_unserved_load': sum(1 for s in steps if sum(s['load_unserved_w'].values()) > 1e-6),
        'steps_with_water_shortfall': sum(1 for s in steps if any(v['shortfall_m3'] > 1e-9 for v in s['supply'].values())),
        'flags': sorted({f for s in steps for f in s['flags']}),
        'reasons': sorted({r for s in steps for r in s['reasons']}),
        **({'electrical_ac': _ac_summary(ctx, steps)} if ctx['ac'] else {}),
        **({'hydraulic': _hydraulic_summary(ctx, steps)} if ctx['hyd'] else {}),
    }


def run_simulation(request, scenario=None):
    """Run a bounded scenario (1-72 h) and return a validated result; raises on invalid input or failed checks.

    `scenario` (a validated settings.Scenario) is for engineering tests of boundary states; the API
    always uses the configured definition. Its content is hashed into the run identity.
    """
    req = request if isinstance(request, RunRequest) else RunRequest.model_validate(request)
    ctx = _context(req, scenario)
    case, scenario = ctx['case'], ctx['scenario']
    start = require_hour_utc(req.start_utc)
    rows = window(start, req.duration_hours)
    initial = {'upper_m3': scenario.initial_state.upper_storage_m3 or case['upper']['initial_storage_m3'],
               'lower_m3': scenario.initial_state.lower_storage_m3 or case['lower']['initial_storage_m3'],
               'upper_recycled_m3': 0.0, 'transit_to_upper_m3': 0.0, 'transit_to_lower_m3': 0.0,
               **({f'tank_{svc}_m3': v for svc, v in p4tank.initial_levels(ctx['storage']).items()} if ctx['storage'] else {})}
    state, steps = dict(initial), []
    for k, row in enumerate(rows):
        record, state = step(ctx, k, row, state)
        steps.append(record)
    input_hashes = dict(read_config('manifest.json')['files'])
    code_hash = _code_hash()
    request_doc = req.model_dump()
    if not request_doc['extra_events']:
        del request_doc["extra_events"]  # the stored request of an ordinary run keeps its earlier shape
    run_key = canonical_sha256({'request': request_doc, 'scenario': scenario.model_dump(), 'inputs': input_hashes,
                                'engine': ENGINE_VERSION, 'code': code_hash})
    result = {
        'schema_version': '1.0.0', 'case_id': case['case_id'], 'dataset_version': case['dataset_version'],
        'simulation_run_id': str(uuid5(RUN_NAMESPACE, 'run/' + run_key)), 'status': 'valid', 'provenance': 'calculated',
        'scenario_id': scenario.scenario_id, 'scenario_name': scenario.name, 'dispatch_mode': req.dispatch_mode,
        'manual_pump_fraction': req.manual_pump_fraction, 'start_utc': req.start_utc,
        'end_utc': (start + timedelta(hours=req.duration_hours)).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'duration_hours': req.duration_hours, 'step_seconds': ctx['dt'], 'request': request_doc,
        'engine_version': ENGINE_VERSION, 'code_sha256': code_hash, 'input_hashes': input_hashes, 'forcing_ref': FORCING_REF,
        'solvers': {'electrical': p3.SOLVER, 'water_network': p4.SOLVER, 'hydrology': 'M1 soil-groundwater-routing stores (calculated)',
                    'hydraulics': 'quadratic head loss at reference flow, start-of-step head',
                    **({'electrical_ac_verification': ctx['ac'].label()} if ctx['ac'] else {}),
                    **({'water_network_hydraulic_verification': ctx['hyd'].label()} if ctx['hyd'] else {})},
        'initial_state': initial, 'final_state': state, 'steps': steps,
        'summary': _summary(ctx, steps, initial, state),
        'validation': {'passed': True, 'checks_per_step': 'see validation.CHECKS',
                       'max_abs_residual': {k: max(abs(s[k]) for s in steps) for k in
                                            ['residual_upper_m3', 'residual_lower_m3', 'residual_system_m3', 'residual_supply_ledger_m3', 'residual_electricity_w',
                                             'residual_pumping_power_w']}},
        'limitations': run_limitations(bool(ctx['ac']), bool(ctx['hyd'])),
    }
    return result
