"""Per-step acceptance checks (spec 04 Validation). Any failure raises; failed runs are never returned as valid."""

CHECKS = ['upper/lower/system water residuals', 'supply ledger residual', 'electricity residual',
          'non-negative stores and transit', 'full-storage bounds', 'minimum storage not breached by withdrawals',
          'turbine and pump ratings, flow and head envelopes', 'import/export limits, never simultaneous',
          'solar AC rating and zero at night', 'return pump never shed', 'grid outage safe shutdown',
          'pumped deliveries use exactly the served pumping power (DR-001 E1)',
          'service tanks within capacity and released no lower than the reserve (DR-002)']


class SimulationValidationError(ValueError):
    def __init__(self, message, details=None):
        super().__init__(message)
        self.details = details or {}


def validate_step(s, case, upper_pre, lower_pre):
    u, lw, prov = case['upper'], case['lower'], case['provisional']
    h, p, g, sol = case['hydro'], case['pump'], case['grid'], case['solar']
    errors = []

    def tol(scale):
        return max(prov['water_residual_absolute_m3'], prov['water_residual_relative'] * scale)

    for key, scale in [('residual_upper_m3', u['full_storage_m3']), ('residual_lower_m3', lw['full_storage_m3']),
                       ('residual_system_m3', u['full_storage_m3']), ('residual_supply_ledger_m3', lw['full_storage_m3'])]:
        if abs(s[key]) > tol(scale):
            errors.append(f'{key}={s[key]}')
    if abs(s['residual_electricity_w']) > prov['electricity_residual_w']:
        errors.append(f"residual_electricity_w={s['residual_electricity_w']}")
    if abs(s['residual_pumping_power_w']) > prov['electricity_residual_w']:
        errors.append(f"residual_pumping_power_w={s['residual_pumping_power_w']}")

    eps = 1e-6
    for key in ['upper_storage_end_m3', 'lower_storage_end_m3', 'transit_to_upper_end_m3', 'transit_to_lower_end_m3',
                'upper_recycled_end_m3', 'turbine_release_m3', 'pump_withdrawal_m3', 'upper_spill_m3', 'lower_spill_m3']:
        if s[key] < -eps:
            errors.append(f'negative {key}')
    if s['upper_storage_end_m3'] > u['full_storage_m3'] + eps or s['lower_storage_end_m3'] > lw['full_storage_m3'] + eps:
        errors.append('storage above full after spill')
    if s['upper_storage_end_m3'] < min(u['min_storage_m3'], upper_pre) - eps:
        errors.append('upper below minimum due to release')
    if s['lower_storage_end_m3'] < min(lw['min_storage_m3'], lower_pre) - eps:
        errors.append('lower below minimum due to withdrawal')

    for flow, power, status in zip(s['hydro_unit_flow_m3_s'], s['hydro_unit_power_w'], s['hydro_unit_status']):
        if power > h['rated_power_w_per_unit'] + eps:
            errors.append('turbine above rated power')
        if status == 'running' and not h['min_flow_m3_s_per_unit'] - eps <= flow <= h['max_flow_m3_s_per_unit'] + eps:
            errors.append('turbine flow outside unit range')
        if status != 'running' and (flow or power):
            errors.append('non-running turbine has output')
    if s['hydro_power_w'] > 0 and not h['min_operating_head_m'] - eps <= s['hydro_net_head_m'] <= h['max_operating_head_m'] + eps:
        errors.append('turbine net head outside envelope')
    for flow, power in zip(s['pump_unit_flow_m3_s'], s['pump_unit_power_w']):
        if power > p['rated_power_w_per_unit'] + eps or flow > p['max_flow_m3_s_per_unit'] + eps:
            errors.append('pump above rating')
    if s['pump_power_w'] > 0 and not p['min_operating_head_m'] - eps <= s['pump_head_m'] <= p['max_operating_head_m'] + eps:
        errors.append('pump head outside envelope')

    if s['import_w'] > g['import_limit_w'] + eps or s['export_w'] > g['export_limit_w'] + eps:
        errors.append('PCC limit exceeded')
    if s['import_w'] > eps and s['export_w'] > eps:
        errors.append('simultaneous import and export')
    if s['solar_ac_w'] > sol['ac_capacity_w'] + eps or (s['poa_w_m2'] <= 0 and s['solar_ac_w'] > 0):
        errors.append('solar output invalid')
    if s['load_unserved_w']['return_pump'] > eps:
        errors.append('return pump shed after water was committed')
    if any(e['event_type'] == 'grid_outage' for e in s['active_events']):
        if s['generation_used_w'] > eps or s['import_w'] > eps or s['export_w'] > eps or s['pump_power_w'] > eps:
            errors.append('grid outage without safe shutdown')
    for svc, t in (s.get('service_storage') or {}).items():  # DR-002 tank bounds; release never below the reserve
        if t['end_m3'] < -eps or t['end_m3'] > t['capacity_m3'] + eps:
            errors.append(f'{svc} service tank outside capacity')
        if t['release_m3'] > 0 and t['end_m3'] < t['reserve_m3'] - eps:
            errors.append(f'{svc} service tank released below reserve')
    if errors:
        raise SimulationValidationError(f"Step {s['step_index']} failed validation: {errors}", {'step_index': s['step_index'], 'errors': errors})
