from fastapi import FastAPI, HTTPException
from .config import read_config
from .contracts import RunRequest
from .registry import registry, identity_digest, VERSION
from .simulation import run_simulation, SimulationValidationError
from .simulation.mapping import metric_records
from .simulation.settings import scenarios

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


@app.get("/simulation/scenarios")
def list_scenarios():
    """Configured scenario definitions (synthetic; events are simulated, never actuated)."""
    return [s.model_dump() for s in scenarios().values()]


@app.post("/simulation/runs")
def simulate(request: RunRequest, include_metrics: bool = False):
    """Run the deterministic engine and return a validated result. Nothing is persisted here: the API
    service owns persistence (M3). A run failing physical validation is an error, never a result."""
    try:
        result = run_simulation(request)
    except SimulationValidationError as error:
        raise HTTPException(status_code=500, detail={'status': 'invalid', 'message': str(error), **error.details})
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error))
    if include_metrics:
        result['metric_records'] = metric_records(result)
    return result
