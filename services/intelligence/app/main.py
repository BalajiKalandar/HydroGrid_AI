import os
import urllib.error
from uuid import UUID
from fastapi import FastAPI, HTTPException
from pydantic import Field
from .config import read_config
from .contracts import AiAssessment, Contract, RunRequest
from .ai.orchestrator import assess
from .ai.evidence import HttpEvidence
from .registry import registry, identity_digest, VERSION
from .simulation import run_simulation, SimulationValidationError
from .simulation.mapping import metric_records
from .simulation.settings import scenarios
from .monitoring import monitoring
from .inspection import catalog
from .forecast_contracts import ForecastInput, ForecastResult
from .forecasting import forecast

app = FastAPI(title="HydroGrid Intelligence")


@app.get("/health")
def health():
    return {"status": "ok", "service": "intelligence", "mode": "synthetic"}


@app.get("/registry")
def get_registry():
    """Deterministic representative registry (UTM EPSG:32643 geometry) for the API to persist."""
    assets, connections, sensors = registry()
    manifest = read_config('assets/registry-manifest.json')
    return {'dataset_version': VERSION, 'identity_sha256': identity_digest(assets, connections, sensors),
            'accepted': manifest['accepted'], 'assets': assets, 'connections': connections, 'sensors': sensors}


@app.get("/inspection/catalog")
def inspection_catalog():
    """Procedural synthetic inspection images (base64 PNG) with annotations and rule-based analysis."""
    return catalog()


class AssessRequest(Contract):
    question: str = Field(min_length=1, max_length=2000)
    simulation_run_id: UUID
    step_index: int | None = Field(default=None, ge=0, le=71)


@app.post("/assistant/assess")
def assistant_assess(request: AssessRequest):
    """Optional LLM explanation over persisted evidence, with deterministic fallback. Never actuates."""
    evidence = HttpEvidence(os.environ.get('API_URL', 'http://api:3001'))
    try:
        result = assess(request.question, str(request.simulation_run_id), request.step_index, evidence)
    except urllib.error.HTTPError as error:
        raise HTTPException(status_code=404 if error.code == 404 else 502, detail=f'Evidence unavailable: {error.code}')
    except urllib.error.URLError as error:
        raise HTTPException(status_code=503, detail=f'Evidence source unreachable: {error.reason}')
    return AiAssessment.model_validate(result).model_dump(mode='json')


@app.get("/simulation/scenarios")
def list_scenarios():
    """Configured scenario definitions (synthetic; events are simulated, never actuated)."""
    return [s.model_dump() for s in scenarios().values()]


@app.post("/forecasts", response_model=ForecastResult)
def forecasts(request: ForecastInput):
    """Causal synthetic forecast from an explicit historical snapshot; never persists or actuates."""
    try:
        return forecast(request)
    except SimulationValidationError as error:
        raise HTTPException(status_code=500, detail={'status': 'invalid_forecast', 'message': str(error)})
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error))


@app.post("/simulation/runs")
def simulate(request: RunRequest, include_metrics: bool = False, include_monitoring: bool = False):
    """Run the deterministic engine and return a validated result. Nothing is persisted here: the API
    service owns persistence (M3). A run failing physical validation is an error, never a result.
    include_monitoring adds simulated observations, detector anomalies and their evaluation (M6)."""
    try:
        result = run_simulation(request)
    except SimulationValidationError as error:
        raise HTTPException(status_code=500, detail={'status': 'invalid', 'message': str(error), **error.details})
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error))
    if include_metrics:
        result['metric_records'] = metric_records(result)
    if include_monitoring:
        result.update(monitoring(result))
    return result
