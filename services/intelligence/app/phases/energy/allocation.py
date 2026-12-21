"""Phase 2 owns allocation: hydro target and return-pump request per dispatch mode.

Rule-based M2 policy (ROADMAP: rule-based hybrid first). Safety thresholds override every mode and the
shared controller then enforces physical limits, so no request (including manual) can bypass them.

Pumping policy (dispatch.json `floating_solar_allocation`): pump power never exceeds the current
floating-PV AC output and never needs hydro release or import beyond the PCC limit, so it can never
cause unserved load. The bus is fungible: local load may be served by import while solar is
allocated to pumping; that is accounted, not hidden. Hydro-to-pump cycling is never requested.
"""
import math

INF = math.inf


def allocate(mode, *, local_load_w, solar_w, upper_m3, lower_m3, seasonal_target_m3, case, settings,
             loss_fraction, import_limit_w, export_limit_w, manual_pump_fraction=None):
    """Return {'hydro_target_w', 'pump_request_w', 'storage_position', 'reasons'} before physical limits."""
    u, lw = case['upper'], case['lower']
    keep = 1 - loss_fraction
    reasons = []
    band = settings['hybrid']['storage_band_m3']
    deficit = max(0.0, local_load_w / keep - solar_w)          # generation needed to avoid any import
    essential = max(0.0, deficit - import_limit_w)              # generation needed to avoid unserved load
    position = max(-1.0, min(1.0, (upper_m3 - seasonal_target_m3) / band))
    rated_hydro = case['hydro']['unit_count'] * case['hydro']['rated_power_w_per_unit']
    rated_pump = case['pump']['unit_count'] * case['pump']['rated_power_w_per_unit']

    # Hydro target: safety thresholds first, then mode preference.
    if upper_m3 >= u['normal_max_m3']:
        hydro = INF
        reasons.append('upper_controlled_release_at_or_above_normal_max')
    elif upper_m3 <= u['min_storage_m3']:
        hydro = 0.0
        reasons.append('upper_at_minimum_no_turbine_release')
    elif upper_m3 <= u['normal_min_m3']:
        hydro = essential
        reasons.append('upper_conservation_turbine_only_to_avoid_unserved_load')
    elif mode == 'grid_priority':
        hydro = INF
    elif mode == 'manual' and manual_pump_fraction > 0:
        hydro = essential  # pumping requested: never release hydro for export at the same time (cycling)
    elif mode in ('hybrid', 'manual') and position > 0:
        hydro = INF if position >= 1 else deficit + position * rated_hydro
        reasons.append('storage_above_seasonal_target_release_for_export')
    else:  # water_priority, or hybrid/manual at or below the seasonal target: conserve upper storage
        hydro = essential
    if lower_m3 >= lw['normal_max_m3'] and hydro > deficit and upper_m3 < u['normal_max_m3']:
        hydro = deficit
        reasons.append('lower_high_discretionary_release_restricted')

    # Pump request (P4 discretionary).
    headroom = max(0.0, (solar_w + import_limit_w) * keep - local_load_w)
    if upper_m3 >= u['normal_max_m3']:
        pump = 0.0
        reasons.append('pumping_blocked_during_controlled_release')
    elif mode == 'water_priority':
        pump = solar_w
    elif mode == 'grid_priority':
        pump = max(0.0, solar_w * keep - local_load_w - export_limit_w)
    elif mode == 'hybrid':
        if position > 0:
            pump = 0.0
        else:
            f0 = settings['hybrid']['pump_fraction_at_target']
            pump = solar_w * min(1.0, f0 + (-position) * (1 - f0))
    else:
        pump = manual_pump_fraction * rated_pump
        if pump > min(solar_w, headroom) + 1e-9:
            reasons.append('manual_pump_request_limited_by_solar_allocation_or_import_headroom')
    pump = min(pump, solar_w, headroom)
    return {'hydro_target_w': hydro, 'pump_request_w': pump, 'storage_position': position, 'reasons': reasons}
