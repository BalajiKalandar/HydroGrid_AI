"""Python runtime counterparts of packages/contracts/src/v1.ts (no second root contract package)."""
from typing import Literal
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, model_validator
import re
from datetime import datetime

Provenance = Literal['synthetic_assumed','synthetic_generated','calculated','simulated_observation','externally_sourced','ai_derived']
Mode = Literal['water_priority','grid_priority','hybrid','manual']
Quality = Literal['good','suspect','bad','missing','estimated','out_of_range']
Unit = Literal['m3','m3/s','mm','m','Pa','W','Wh','V','A','Hz','W/m2','degC','fraction','mm/s','mg/L']

class Contract(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)

def require_utc(value: str):
    if not value.endswith('Z'):
        raise ValueError('Timestamp must be UTC with Z suffix')
    datetime.fromisoformat(value.replace('Z', '+00:00'))
    return value

class Envelope(Contract):
    schema_version: Literal['1.0.0']
    dataset_version: str = Field(min_length=1)
    case_id: Literal['HG-001']
    scenario_id: str = Field(pattern=r'^SCN-\d{3}$')
    simulation_run_id: UUID
    asset_id: UUID
    step_index: int = Field(ge=0, strict=True)
    timestamp_utc: str
    provenance: Provenance

    @model_validator(mode='after')
    def utc(self):
        require_utc(self.timestamp_utc)
        return self

class MetricRecord(Envelope):
    metric_code: str = Field(min_length=1)
    value: FiniteFloat | None
    unit: Unit
    quality_flag: Quality

    @model_validator(mode='after')
    def missing(self):
        if (self.value is None) != (self.quality_flag == 'missing'):
            raise ValueError('Null and missing quality must agree')
        return self

class RunRequest(Contract):
    schema_version: Literal['1.0.0']
    scenario_id: Literal['SCN-001','SCN-002','SCN-003','SCN-004','SCN-005','SCN-006','SCN-007','SCN-008','SCN-009','SCN-010']
    dispatch_mode: Mode
    duration_hours: int = Field(ge=1, le=72, strict=True)
    start_utc: str
    manual_pump_fraction: FiniteFloat | None = Field(default=None, ge=0, le=1)

    @model_validator(mode='after')
    def valid_request(self):
        require_utc(self.start_utc)
        if self.dispatch_mode == 'manual' and self.manual_pump_fraction is None:
            raise ValueError('Manual mode requires pump fraction')
        return self

class PointGeometry(Contract):
    type: Literal['Point']
    coordinates: tuple[FiniteFloat,FiniteFloat]

class LineGeometry(Contract):
    type: Literal['LineString']
    coordinates: list[tuple[FiniteFloat,FiniteFloat]] = Field(min_length=2)

class PolygonGeometry(Contract):
    type: Literal['Polygon']
    coordinates: list[list[tuple[FiniteFloat,FiniteFloat]]] = Field(min_length=1)

    @model_validator(mode='after')
    def rings(self):
        if any(len(r)<4 or r[0]!=r[-1] for r in self.coordinates):
            raise ValueError('Polygon rings must be closed with at least four positions')
        return self

class Port(Contract):
    port_id: str = Field(min_length=1)
    domain: Literal['hydraulic','electrical','mechanical','monitoring']

class Asset(Contract):
    asset_id: UUID
    asset_code: str = Field(pattern=r'^HG001-P[1-4]-[A-Z]{3}\d{3}$')
    case_id: Literal['HG-001']
    phase_id: int = Field(ge=1,le=4,strict=True)
    parent_asset_id: UUID | None
    asset_type: str = Field(min_length=1)
    name: str = Field(min_length=1)
    geometry: PointGeometry | LineGeometry | PolygonGeometry
    horizontal_crs: Literal['EPSG:32643']
    elevation_m: FiniteFloat
    vertical_datum_id: Literal['HG001-VD-01']
    design_parameters: dict[str,FiniteFloat|str|bool]
    criticality: Literal['low','medium','high','critical']
    model_ref: str | None
    simulation_ref: str | None
    provenance: Provenance
    schema_version: Literal['1.0.0']
    dataset_version: str = Field(min_length=1)
    ports: list[Port]

class Connection(Contract):
    connection_id: UUID
    source_asset_id: UUID
    source_port_id: str | None
    target_asset_id: UUID
    target_port_id: str | None
    connection_type: Literal['contains','hydraulic_connects','electrical_connects','mechanical_connects','monitors','serves','depends_on','located_on']
    directionality: Literal['directed','bidirectional']
    design_parameters: dict[str,FiniteFloat|str|bool]
    provenance: Provenance

    @model_validator(mode='after')
    def physical_ports(self):
        if self.connection_type.endswith('_connects') and not (self.source_port_id and self.target_port_id):
            raise ValueError('Physical connections require ports')
        return self

def adapt_legacy_watershed(value: dict, *, asset_id: str, simulation_run_id: str, scenario_id: str):
    if value.get('provenance') != 'synthetic':
        raise ValueError('Only the synthetic legacy fixture is supported')
    storage = value['storageM3']
    if not isinstance(storage, (float, int)) or storage < 0:
        raise ValueError('Invalid legacy storage')
    return MetricRecord(schema_version='1.0.0',dataset_version='legacy-v0-adapted',case_id='HG-001',
        asset_id=asset_id,simulation_run_id=simulation_run_id,scenario_id=scenario_id,
        step_index=0,timestamp_utc=value['timestamp'],provenance='synthetic_assumed',
        metric_code='reservoir.storage',value=storage,unit='m3',quality_flag='estimated')
