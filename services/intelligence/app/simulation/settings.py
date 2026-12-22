"""Typed dispatch policy and scenario definitions (L0 config, hashed in data/synthetic/manifest.json)."""
from typing import Literal
from datetime import datetime
from pydantic import Field, FiniteFloat, model_validator
from ..config import read_config
from ..contracts import Contract, require_utc

LOAD_CATEGORIES = ('return_pump', 'residential', 'commercial', 'industrial', 'agricultural', 'station_auxiliary',
                   'water_infrastructure', 'water_distribution_pumping', 'irrigation_pumping')
EventType = Literal['turbine_trip', 'pump_trip', 'grid_outage', 'transformer_outage', 'pipeline_leak']
def require_hour_utc(value):
    require_utc(value)
    t = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if t.minute or t.second or t.microsecond:
        raise ValueError('Timestamp must be aligned to the hour')
    return t


EVENT_TARGET_PREFIX = {'turbine_trip': 'HG001-P2-TRB', 'pump_trip': 'HG001-P4-PMP', 'grid_outage': 'HG001-P3-GRD',
                       'transformer_outage': 'HG001-P3-TRF', 'pipeline_leak': 'HG001-P4-MZN'}


class Hybrid(Contract):
    storage_band_m3: FiniteFloat = Field(gt=0)
    pump_fraction_at_target: FiniteFloat = Field(ge=0, le=1)


class DispatchSettings(Contract):
    schema_version: Literal['1.0.0']
    provenance: Literal['synthetic_assumed']
    status: str
    pump_energy_source: Literal['floating_solar_allocation']
    pump_energy_source_note: str
    mode_rules: dict[Literal['water_priority', 'grid_priority', 'hybrid', 'manual'], str] = Field(min_length=4)
    hybrid: Hybrid
    demand_peak_hour_ist: dict[str, FiniteFloat]
    load_shed_order: list[str] = Field(min_length=9, max_length=9)
    fpv_cell_temperature_model: str
    agricultural_water_profile: Literal['uniform_hourly']
    head_evaluation: Literal['start_of_step_explicit']
    lookahead_hours: Literal[0]
    lookahead_note: str

    @model_validator(mode='after')
    def shed_every_load_exactly_once(self):
        # Every electrical load category must be sheddable exactly once (DR-001 added the pumping categories).
        if sorted(self.load_shed_order) != sorted(LOAD_CATEGORIES):
            raise ValueError(f'load_shed_order must list each of {sorted(LOAD_CATEGORIES)} exactly once')
        return self


class PhysicalEvent(Contract):
    event_type: EventType
    target_asset_code: str
    start_offset_h: int = Field(ge=0, strict=True)
    duration_h: int = Field(ge=1, strict=True)
    parameters: dict[str, FiniteFloat]

    @model_validator(mode='after')
    def valid_target(self):
        if not self.target_asset_code.startswith(EVENT_TARGET_PREFIX[self.event_type]):
            raise ValueError(f'{self.event_type} cannot target {self.target_asset_code}')
        if self.event_type == 'transformer_outage' and self.target_asset_code not in ('HG001-P3-TRF002', 'HG001-P3-TRF003'):
            raise ValueError('Only distribution transformers TRF002/TRF003 are modelled for outages')
        if self.event_type == 'pipeline_leak' and not 0 < self.parameters.get('leak_m3_s', 0) <= 0.1:
            raise ValueError('pipeline_leak requires 0 < leak_m3_s <= 0.1')
        return self

    def active(self, step):
        return self.start_offset_h <= step < self.start_offset_h + self.duration_h


class InitialState(Contract):
    upper_storage_m3: FiniteFloat | None = Field(default=None, gt=0)
    lower_storage_m3: FiniteFloat | None = Field(default=None, gt=0)


class DemandOverrides(Contract):
    electrical_load_multiplier: FiniteFloat | None = Field(default=None, gt=0, le=2)
    multiplier_hours_ist: list[int] = []


class Scenario(Contract):
    scenario_id: str = Field(pattern=r'^SCN-\d{3}$')
    name: str
    mandatory: bool
    implementation_status: str
    duration_hours: int = Field(ge=1, le=72, strict=True)
    default_start_utc: str
    initial_state: InitialState
    demand_overrides: DemandOverrides
    physical_events: list[PhysicalEvent]
    sensor_events: list[dict]
    expected_behaviour: str

    @model_validator(mode='after')
    def hourly_start(self):
        require_hour_utc(self.default_start_utc)
        return self


def dispatch_settings():
    return DispatchSettings.model_validate(read_config('config/dispatch.json')).model_dump()


def scenarios():
    raw = read_config('config/scenarios.json')
    return {s['scenario_id']: Scenario.model_validate(s) for s in raw['scenarios']}
