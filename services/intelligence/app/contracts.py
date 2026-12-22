"""Python runtime counterparts of packages/contracts/src/v1.ts (no second root contract package)."""
from typing import Literal
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, StrictBool, model_validator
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
    case_id: str = Field(pattern=r'^[A-Z]{2,4}-\d{3}$')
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
    scenario_id: str = Field(pattern=r'^SCN-\d{3}$')  # project bundles define their own scenario templates
    dispatch_mode: Mode
    duration_hours: int = Field(ge=1, le=72, strict=True)
    start_utc: str
    manual_pump_fraction: FiniteFloat | None = Field(default=None, ge=0, le=1)
    # B3: opt-in AC load-flow verification of the committed dispatch (provisional network); default off.
    ac_load_flow: StrictBool = False
    # B3b: opt-in steady-state hydraulic verification of the committed supply (provisional network); default off.
    hydraulic_network: StrictBool = False
    # What-if: user-defined physical events added to the scenario's own (same validated event model, max 6).
    # Stored in the run request (and hashed into its identity) only when present.
    extra_events: list[dict] = Field(default_factory=list, max_length=6)

    @model_validator(mode='after')
    def valid_request(self):
        require_utc(self.start_utc)
        if self.dispatch_mode == 'manual' and self.manual_pump_fraction is None:
            raise ValueError('Manual mode requires pump fraction')
        from .simulation.settings import PhysicalEvent  # lazy: settings imports this module
        events = [PhysicalEvent.model_validate(e) for e in self.extra_events]
        for i, e in enumerate(events):
            if e.start_offset_h >= self.duration_hours:
                raise ValueError(f'Event {i + 1} starts after the run ends')
            allowed = {'leak_m3_s'} if e.event_type == 'pipeline_leak' else set()
            if set(e.parameters) - allowed:
                raise ValueError(f'Event {i + 1} has unsupported parameters')
            for f in events[:i]:
                if (f.event_type, f.target_asset_code) == (e.event_type, e.target_asset_code) and \
                        f.start_offset_h < e.start_offset_h + e.duration_h and e.start_offset_h < f.start_offset_h + f.duration_h:
                    raise ValueError(f'Event {i + 1} overlaps another {e.event_type} on {e.target_asset_code}')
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
    case_id: str = Field(pattern=r'^[A-Z]{2,4}-\d{3}$')
    phase_id: int = Field(ge=1,le=4,strict=True)
    parent_asset_id: UUID | None
    asset_type: str = Field(min_length=1)
    name: str = Field(min_length=1)
    geometry: PointGeometry | LineGeometry | PolygonGeometry
    horizontal_crs: str = Field(pattern=r'^EPSG:\d{4,5}$')
    elevation_m: FiniteFloat
    vertical_datum_id: str = Field(min_length=1)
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

class Observation(Contract):
    """L4 simulated sensor reading (spec 03); null value only with missing quality."""
    observation_id: UUID
    sensor_id: UUID
    asset_id: UUID
    asset_code: str = Field(pattern=r'^HG001-P[1-4]-[A-Z]{3}\d{3}$')
    simulation_run_id: UUID
    scenario_id: str = Field(pattern=r'^SCN-\d{3}$')
    step_index: int = Field(ge=0, strict=True)
    timestamp_utc: str
    metric_code: str = Field(min_length=1)
    observed_value: FiniteFloat | None
    unit: Unit
    quality_flag: Quality
    received_at_utc: str
    sequence_number: int = Field(ge=0, strict=True)
    dataset_version: str = Field(min_length=1)
    provenance: Literal['simulated_observation']
    schema_version: Literal['1.0.0']

    @model_validator(mode='after')
    def consistent(self):
        require_utc(self.timestamp_utc)
        require_utc(self.received_at_utc)
        if (self.observed_value is None) != (self.quality_flag == 'missing'):
            raise ValueError('Null and missing quality must agree')
        return self

class Anomaly(Contract):
    """Detector output; derived from observations only (never from engine truth or labels)."""
    anomaly_id: UUID
    simulation_run_id: UUID
    scenario_id: str = Field(pattern=r'^SCN-\d{3}$')
    detector_version: str = Field(min_length=1)
    category: Literal['leak','unit_unavailable_suspected','transformer_overload','transformer_loading_warning','supply_interruption']
    anomaly_type: Literal['point','contextual','collective']
    phase_id: int = Field(ge=1, le=4, strict=True)
    asset_code: str = Field(pattern=r'^HG001-P[1-4]-[A-Z]{3}\d{3}$')
    asset_id: UUID
    severity: Literal['minor','moderate','major','critical']
    start_step: int = Field(ge=0, strict=True)
    end_step: int = Field(ge=0, strict=True)
    detected_step: int = Field(ge=0, strict=True)
    onset_utc: str
    detected_utc: str
    end_utc: str
    method: str = Field(min_length=1)
    evidence: dict
    estimated_magnitude: dict | None
    confidence: Literal['low','medium','high']
    provenance: Literal['calculated']
    schema_version: Literal['1.0.0']

    @model_validator(mode='after')
    def ordered(self):
        if not self.start_step <= self.detected_step <= max(self.end_step, self.detected_step) or self.end_step < self.start_step:
            raise ValueError('Anomaly steps out of order')
        return self

class EvidenceRef(Contract):
    evidence_id: UUID
    tool: Literal['get_system_state','get_asset_state','get_sensor_history','get_active_anomalies','analyze_inspection','get_forecast',
                  'trace_dependencies','compare_dispatch_modes','evaluate_setpoints','get_constraint_violations',
                  'get_water_energy_balance','get_operational_kpis']
    args: dict
    retrieved_at_utc: str
    summary: str

class Finding(Contract):
    finding_id: UUID
    statement: str = Field(min_length=1)
    status: Literal['confirmed','hypothesis']
    evidence_refs: list[UUID] = Field(min_length=1)

class Action(Contract):
    action: str = Field(min_length=1)
    rationale: str
    requires_human_approval: Literal[True]
    executable: bool
    validation: dict | None

    @model_validator(mode='after')
    def executable_actions_are_validated(self):
        if self.executable and not self.validation:
            raise ValueError('Executable recommendations must carry a setpoint validation')
        return self

class AiAssessment(Contract):
    """Spec 05 response. Every finding must cite evidence retrieved in this assessment; no actuation."""
    assessment_id: UUID
    simulation_run_id: UUID
    question: str = Field(min_length=1, max_length=2000)
    step_index: int = Field(ge=0, strict=True)
    intents: list[str] = Field(min_length=1)
    affected_asset_ids: list[UUID]
    summary: str = Field(min_length=1)
    findings: list[Finding]
    evidence_refs: list[EvidenceRef] = Field(min_length=1)
    probable_causes: list[dict]
    cross_phase_impacts: list[dict]
    recommended_actions: list[Action]
    constraint_status: dict
    confidence_level: Literal['low','medium','high']
    limitations: list[str] = Field(min_length=1)
    generated_by: str = Field(min_length=1)
    llm_used: bool
    provenance: Literal['calculated','ai_derived']
    schema_version: Literal['1.0.0']
    created_at_utc: str

    @model_validator(mode='after')
    def cited(self):
        known = {e.evidence_id for e in self.evidence_refs}
        if any(ref not in known for f in self.findings for ref in f.evidence_refs):
            raise ValueError('Every finding must cite evidence retrieved in this assessment')
        require_utc(self.created_at_utc)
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
