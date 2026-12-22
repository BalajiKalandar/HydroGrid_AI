"""B2 causal forecast exchange; mirrors the shared TypeScript contracts."""
from datetime import timedelta
from typing import Annotated, Literal
from uuid import UUID
from pydantic import Field, FiniteFloat, model_validator
from .contracts import Contract, Mode
from .simulation.settings import require_hour_utc

Nonnegative = Annotated[FiniteFloat, Field(ge=0)]
Status = Literal['running', 'standby', 'faulted']
LOADS = ('residential', 'commercial', 'industrial', 'agricultural', 'station_auxiliary', 'water_infrastructure')
WATER = ('environment', 'municipal', 'industrial', 'agricultural')


class ForecastHistory(Contract):
    step_index: int = Field(ge=0, le=71, strict=True)
    timestamp_utc: str
    interval_end_utc: str
    upper_storage_start_m3: Nonnegative
    upper_storage_end_m3: Nonnegative
    lower_storage_end_m3: Nonnegative
    transit_to_upper_end_m3: Nonnegative
    transit_to_lower_end_m3: Nonnegative
    upper_recycled_end_m3: Nonnegative
    # DR-002 service-tank levels at the end of the hour (absent for runs persisted before DR-002).
    tank_municipal_end_m3: Nonnegative | None = None
    tank_industrial_end_m3: Nonnegative | None = None
    natural_inflow_m3: Nonnegative
    rainfall_mm: Nonnegative
    poa_w_m2: Nonnegative
    air_temperature_c: FiniteFloat
    upper_evaporation_m3: Nonnegative
    load_demand_w: dict[str, Nonnegative]
    water_demand_m3: dict[str, Nonnegative]
    hydro_unit_status: list[Status] = Field(min_length=2, max_length=2)
    pump_unit_status: list[Status] = Field(min_length=2, max_length=2)
    distribution_transformers_available: int = Field(ge=0, le=2, strict=True)
    grid_outage: bool

    @model_validator(mode='after')
    def valid(self):
        if require_hour_utc(self.interval_end_utc) != require_hour_utc(self.timestamp_utc) + timedelta(hours=1):
            raise ValueError('History intervals must be one hour')
        if set(self.load_demand_w) != set(LOADS) or set(self.water_demand_m3) != set(WATER):
            raise ValueError('History must contain exactly the documented demand categories')
        if self.upper_recycled_end_m3 > self.upper_storage_end_m3:
            raise ValueError('Recycled volume exceeds upper storage')
        return self


class ForecastInput(Contract):
    schema_version: Literal['1.0.0']
    simulation_run_id: UUID
    scenario_id: Literal['SCN-001','SCN-002','SCN-003','SCN-004','SCN-005','SCN-006','SCN-007','SCN-008','SCN-009','SCN-010']
    as_of_step: int = Field(ge=23, le=71, strict=True)
    dispatch_mode: Mode
    manual_pump_fraction: FiniteFloat | None = Field(default=None, ge=0, le=1)
    objective: Literal['balanced', 'water_security', 'grid_exchange'] = 'balanced'
    history: list[ForecastHistory] = Field(min_length=24, max_length=24)

    @model_validator(mode='after')
    def causal(self):
        if self.dispatch_mode == 'manual' and self.manual_pump_fraction is None:
            raise ValueError('Manual forecasts require a bounded pump fraction')
        for i, row in enumerate(self.history):
            if row.step_index != self.as_of_step - 23 + i:
                raise ValueError('History must end at the cutoff, with 24 contiguous steps')
            if i and row.timestamp_utc != self.history[i - 1].interval_end_utc:
                raise ValueError('History timestamps must be contiguous')
        return self


class ForecastPoint(Contract):
    timestamp_utc: str
    interval_end_utc: str
    upper_storage_m3: Nonnegative
    lower_storage_m3: Nonnegative
    inflow_m3_s: Nonnegative
    hydro_generation_w: Nonnegative
    solar_generation_w: Nonnegative
    electricity_demand_w: Nonnegative
    water_demand_m3_s: Nonnegative
    pump_power_w: Nonnegative


class Residuals(Contract):
    residual_upper_m3: Nonnegative
    residual_lower_m3: Nonnegative
    residual_system_m3: Nonnegative
    residual_supply_ledger_m3: Nonnegative
    residual_electricity_w: Nonnegative


class ForecastValidation(Contract):
    passed: Literal[True]
    max_abs_residual: Residuals


class ForecastCandidate(Contract):
    dispatch_mode: Mode
    feasible: bool
    rejection_reason: str | None
    ranking_key: list[FiniteFloat] | None = Field(min_length=6, max_length=6)
    upper_storage_end_m3: Nonnegative | None
    lower_storage_end_m3: Nonnegative | None
    net_export_wh: FiniteFloat | None
    pump_energy_wh: Nonnegative | None
    water_shortfall_m3: Nonnegative | None
    electricity_unserved_wh: Nonnegative | None
    spill_m3: Nonnegative | None
    validation: ForecastValidation | None


class ForecastRecommendation(Contract):
    dispatch_mode: Mode
    objective: Literal['balanced', 'water_security', 'grid_exchange']
    requires_human_approval: Literal[True]
    executable: Literal[False]
    ranking_order: list[str] = Field(min_length=6, max_length=6)
    rationale: str = Field(min_length=1)


class ForecastSchedule(Contract):
    """Advisory hourly mode schedule (policy rollout on the best fixed mode); never executable."""
    hourly_modes: list[Literal['water_priority', 'grid_priority', 'hybrid']] = Field(min_length=24, max_length=24)
    base_mode: Literal['water_priority', 'grid_priority', 'hybrid']
    changed_hours: int = Field(ge=0, le=24, strict=True)
    requires_human_approval: Literal[True]
    executable: Literal[False]
    feasible: Literal[True]
    rejection_reason: None
    ranking_key: list[FiniteFloat] = Field(min_length=6, max_length=6)
    upper_storage_end_m3: Nonnegative
    lower_storage_end_m3: Nonnegative
    net_export_wh: FiniteFloat
    pump_energy_wh: Nonnegative
    water_shortfall_m3: Nonnegative
    electricity_unserved_wh: Nonnegative
    spill_m3: Nonnegative
    validation: ForecastValidation


class ForecastResult(Contract):
    schema_version: Literal['1.0.0']
    forecast_id: UUID
    simulation_run_id: UUID
    scenario_id: str
    as_of_step: int = Field(ge=23, le=71, strict=True)
    issued_at_utc: str
    history_start_utc: str
    horizon_hours: Literal[24]
    model_version: str
    input_sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    code_sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    provenance: Literal['calculated']
    synthetic: Literal[True]
    data_basis: Literal['synthetic_simulation_history']
    dispatch_mode: Mode
    manual_pump_fraction: FiniteFloat | None = Field(ge=0, le=1)
    points: list[ForecastPoint] = Field(min_length=24, max_length=24)
    steps: list[dict] = Field(min_length=24, max_length=24)
    candidates: list[ForecastCandidate] = Field(min_length=3, max_length=4)
    initial_state: dict[str, Nonnegative]
    validation: ForecastValidation
    solvers: dict[str, str]
    recommendation: ForecastRecommendation
    schedule: ForecastSchedule | None = None
    limitations: list[str] = Field(min_length=1)

    @model_validator(mode='after')
    def timeline_and_recommendation(self):
        start = require_hour_utc(self.issued_at_utc)
        if start - require_hour_utc(self.history_start_utc) != timedelta(hours=24):
            raise ValueError('Forecast history must cover exactly 24 h')
        for i, point in enumerate(self.points):
            if require_hour_utc(point.timestamp_utc) != start + timedelta(hours=i) or require_hour_utc(point.interval_end_utc) != start + timedelta(hours=i + 1):
                raise ValueError('Forecast times must be consecutive after cutoff')
            if self.steps[i]['timestamp_utc'] != point.timestamp_utc or self.steps[i]['step_index'] != i:
                raise ValueError('Engineering trace must match forecast timeline')
        for c in self.candidates:
            if c.feasible != (c.validation is not None and c.ranking_key is not None and c.rejection_reason is None):
                raise ValueError('Candidate feasibility must be explicit')
        if not any(c.feasible and c.dispatch_mode == self.recommendation.dispatch_mode for c in self.candidates):
            raise ValueError('Recommendation must select a validated candidate')
        if self.schedule:
            base = next(c for c in self.candidates if c.dispatch_mode == self.schedule.base_mode)
            if not base.feasible or self.schedule.ranking_key > base.ranking_key:
                raise ValueError('Schedule must not rank worse than its base fixed mode')
        return self


def project_history(steps):
    """Allowlist only. Used by offline evaluation/tests; API uses the identical TS projection."""
    result = []
    tank_keys = {'tank_municipal_end_m3', 'tank_industrial_end_m3'}
    direct = set(ForecastHistory.model_fields) - {'load_demand_w', 'water_demand_m3', 'grid_outage'} - tank_keys
    for row in steps:
        tanks = row.get('service_storage') or {}
        result.append({**{k: row[k] for k in direct},
            # DR-002 tank levels at the end of the hour (omitted for runs before DR-002), as in the TS projection.
            **({'tank_municipal_end_m3': tanks['municipal']['end_m3'], 'tank_industrial_end_m3': tanks['industrial']['end_m3']}
               if 'municipal' in tanks and 'industrial' in tanks else {}),
            'load_demand_w': {k: row['load_demand_w'][k] for k in LOADS},
            'water_demand_m3': {k: row['supply'][k]['target_delivery_m3'] for k in WATER},
            'grid_outage': 'grid_outage_safe_shutdown_no_islanding' in row['reasons']})
    return result
