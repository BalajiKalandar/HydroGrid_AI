"""Typed approved configuration; matches packages/contracts/src/config.ts."""
from typing import Literal
from pydantic import Field, model_validator
from .contracts import Contract

class Upper(Contract):
    bottom_elevation_m: float
    volume_coefficient_m: float
    min_storage_m3: float
    initial_storage_m3: float
    full_storage_m3: float
    normal_min_m3: float
    normal_max_m3: float
    pumping_cutoff_m3: float
    flood_elevation_m: float | None
    crest_elevation_m: float | None

class Lower(Contract):
    bottom_elevation_m: float
    volume_coefficient_m: float
    min_storage_m3: float
    initial_storage_m3: float
    full_storage_m3: float
    normal_min_m3: float
    normal_max_m3: float
    pumping_cutoff_m3: float
    flood_elevation_m: float | None
    crest_elevation_m: float | None

class Hydro(Contract):
    unit_count: float
    rated_power_w_per_unit: float
    min_flow_m3_s_per_unit: float
    max_flow_m3_s_per_unit: float
    turbine_efficiency: float
    generator_efficiency: float
    nominal_net_head_m: float
    loss_reference_m: float
    loss_reference_flow_m3_s: float
    min_operating_head_m: float
    max_operating_head_m: float

class Solar(Contract):
    dc_capacity_w: float
    ac_capacity_w: float
    block_count: float
    module_count: float
    module_power_w: float
    inverter_efficiency: float
    temperature_coefficient_per_c: float
    tilt_deg: float
    azimuth_deg: float
    planning_area_m2: float
    covered_evaporation_reduction_fraction: float
    annual_screening_wh: float

class Pump(Contract):
    unit_count: float
    rated_power_w_per_unit: float
    max_flow_m3_s_per_unit: float
    pump_efficiency: float
    motor_efficiency: float
    drive_efficiency: float
    nominal_head_m: float
    loss_reference_m: float
    loss_reference_flow_m3_s: float
    min_operating_head_m: float
    max_operating_head_m: float
    return_delay_steps: float

class Grid(Contract):
    frequency_hz: float
    pooling_voltage_v: float
    regional_voltage_v: float
    main_transformer_va: float
    distribution_transformer_count: float
    distribution_transformer_va: float
    import_limit_w: float
    export_limit_w: float
    power_factor_target: float
    voltage_min_pu: float
    voltage_max_pu: float
    loading_warning_fraction: float
    loading_limit_fraction: float

class Water(Contract):
    population: float
    households: float
    municipal_zone_count: float
    industry_count: float
    agricultural_zone_count: float
    agricultural_area_m2: float
    municipal_delivered_m3_day: float
    industrial_delivered_m3_day: float
    agricultural_delivered_m3_year: float
    environmental_flow_m3_s: float
    treatment_recovery_fraction: float
    municipal_distribution_efficiency: float
    industrial_distribution_efficiency: float
    irrigation_efficiency: float
    municipal_treatment_output_m3_day: float
    industrial_treatment_output_m3_day: float
    stp_input_capacity_m3_day: float
    etp_input_capacity_m3_day: float
    municipal_tank_count: float
    municipal_tank_capacity_m3: float
    industrial_tank_capacity_m3: float
    wastewater_generation_fraction: float
    wastewater_recovery_fraction: float
    reuse_target_fraction: float
    pressure_min_m: float
    pressure_max_m: float

class Provisional(Contract):
    hydraulic_loss_model: str
    hydro_min_flow: str
    head_map: str
    lower_spill_policy: str
    upper_spill_policy: str
    turbine_delay_steps: float
    upper_seepage_fraction_per_day: float
    lower_seepage_fraction_per_day: float
    lower_local_land_catchment_m2: float
    exposed_basin_runoff_fraction: float
    distribution_head_m: float
    distribution_efficiency: float
    electrical_loss_fraction: float
    solar_nonthermal_loss_fraction: float
    reuse_enabled: bool
    water_residual_absolute_m3: float
    water_residual_relative: float
    electricity_residual_w: float

class CaseConfig(Contract):
    schema_version: Literal["1.0.0"]
    dataset_version: str = Field(min_length=1)
    case_id: str = Field(pattern=r"^[A-Z]{2,4}-\d{3}$")
    provenance: Literal["synthetic_assumed"]
    seed: int
    description: str
    step_seconds: Literal[3600]
    gravity_m_s2: float = Field(gt=0)
    water_density_kg_m3: float = Field(gt=0)
    upper: Upper
    lower: Lower
    hydro: Hydro
    solar: Solar
    pump: Pump
    grid: Grid
    water: Water
    provisional: Provisional
    seasonal_upper_target_m3: list[float] = Field(min_length=12,max_length=12)

    @model_validator(mode='after')
    def physical_ranges(self):
        for r in [self.upper,self.lower]:
            if not (r.volume_coefficient_m>0 and r.min_storage_m3<=r.normal_min_m3<=r.initial_storage_m3<=r.normal_max_m3<=r.pumping_cutoff_m3<=r.full_storage_m3):
                raise ValueError("Reservoir storage ordering invalid")
        for efficiency in [self.hydro.turbine_efficiency,self.hydro.generator_efficiency,self.pump.pump_efficiency,self.pump.motor_efficiency,self.pump.drive_efficiency]:
            if not 0 < efficiency <= 1:
                raise ValueError("Efficiency outside (0,1]")
        if any(v<0 for v in self.seasonal_upper_target_m3):
            raise ValueError("Negative seasonal target")
        return self
