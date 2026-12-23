import os
import urllib.error
from uuid import UUID
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator
from .config import read_config
from .contracts import AiAssessment, Contract, RunRequest
from .ai.orchestrator import assess
from .ai.evidence import HttpEvidence
from .ai.central import answer as central_answer
from .ai.knowledge import HttpKnowledge
from typing import Literal
from .registry import registry, identity_digest, VERSION
from .simulation import run_simulation, SimulationValidationError
from .simulation.mapping import metric_records
from .simulation.settings import scenarios
from .monitoring import monitoring
from .inspection import catalog
from .forecast_contracts import ForecastInput, ForecastResult
from .forecasting import forecast
from .rag.service import corpus_delta, embed_queries
from .rag.uploads import upload_chunks

app = FastAPI(title="HydroGrid Intelligence")

# ---- Project Studio: project-scoped engine requests ---------------------------------------------------
# The API registers a compiled project bundle once (PUT /pds/bundles) and then sends X-HydroGrid-Bundle: <sha>
# with every engine/AI request for that project. Without the header, requests use the built-in HG-001 case.
_BUNDLES: dict = {}


class BundleScope:
    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope['type'] == 'http':
            sha = dict(scope.get('headers') or []).get(b'x-hydrogrid-bundle')
            if sha:
                bundle = _BUNDLES.get(sha.decode())
                if bundle is None:
                    from starlette.responses import JSONResponse
                    await JSONResponse({'detail': 'bundle_unknown'}, status_code=409)(scope, receive, send)
                    return
                from .config import _BUNDLE
                token = _BUNDLE.set(bundle)
                try:
                    await self.inner(scope, receive, send)
                finally:
                    _BUNDLE.reset(token)
                return
        await self.inner(scope, receive, send)


app.add_middleware(BundleScope)


@app.get("/health")
def health():
    return {"status": "ok", "service": "intelligence", "mode": "synthetic"}


@app.get("/geography/terrain")
def geography_terrain():
    from .geography import terrain_grid
    return terrain_grid()


@app.get("/geography/catchments")
def geography_catchments():
    from .geography import catchment_collection
    return catchment_collection()


@app.get("/assistant/status")
def assistant_status():
    """R6: whether an LLM is configured (provider and model only; never keys)."""
    from .ai.provider import Settings
    try:
        settings = Settings.from_env()
    except ValueError as error:
        return {'llm_enabled': False, 'provider': 'invalid', 'model': None, 'error': str(error)}
    enabled = settings.provider != 'disabled'
    return {'llm_enabled': enabled, 'provider': settings.provider, 'model': settings.model if enabled else None}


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
    version_id: UUID | None = None  # Project Studio version (internal; set by the API for project runs)


@app.post("/assistant/assess")
def assistant_assess(request: AssessRequest):
    """Optional LLM explanation over persisted evidence, with deterministic fallback. Never actuates."""
    evidence = HttpEvidence(os.environ.get('API_URL', 'http://api:3001'), version_id=str(request.version_id) if request.version_id else None)
    try:
        result = assess(request.question, str(request.simulation_run_id), request.step_index, evidence)
    except urllib.error.HTTPError as error:
        raise HTTPException(status_code=404 if error.code == 404 else 502, detail=f'Evidence unavailable: {error.code}')
    except urllib.error.URLError as error:
        raise HTTPException(status_code=503, detail=f'Evidence source unreachable: {error.reason}')
    return AiAssessment.model_validate(result).model_dump(mode='json')


class AskContext(Contract):
    simulation_run_id: UUID | None = None
    step_index: int | None = Field(default=None, ge=0, le=71)
    asset_code: str | None = Field(default=None, pattern=r'^HG001-P[1-4]-[A-Z]{3}\d{3}$')
    phase: Literal['P1', 'P2', 'P3', 'P4'] | None = None
    as_of_step: int | None = Field(default=None, ge=0, le=71)


class HistoryTurn(Contract):
    question: str = Field(max_length=2000)
    intents: list[str] = Field(max_length=12)
    scope: dict


class AskRequest(Contract):
    question: str = Field(min_length=1, max_length=2000)
    conversation_id: UUID
    turn_index: int = Field(ge=0)
    context: AskContext = Field(default_factory=AskContext)
    history: list[HistoryTurn] = Field(default_factory=list, max_length=6)
    # Project Studio scope: knowledge and registry evidence come only from this project and twin version.
    project_id: UUID | None = None
    version_id: UUID | None = None
    builtin: bool = True
    project_code: str | None = Field(default=None, max_length=20)
    data_mode: Literal['synthetic', 'measured', 'mixed'] | None = None
    source_ids: dict[str, str] = Field(default_factory=dict)


@app.post("/assistant/ask")
def assistant_ask(request: AskRequest):
    """B5-B7 central assistant over approved knowledge and run evidence. Labelled statements; never actuates."""
    base = os.environ.get('API_URL', 'http://api:3001')
    try:
        return central_answer(request.question, request.context.model_dump(mode='json'), [h.model_dump(mode='json') for h in request.history],
                              HttpEvidence(base, version_id=None if request.builtin else request.version_id),
                              HttpKnowledge(base, project_id=None if request.builtin else request.project_id),
                              conversation_id=str(request.conversation_id),
                              project=None if request.builtin else {'code': request.project_code, 'data_mode': request.data_mode,
                                                                    'source_ids': request.source_ids},
                              turn_index=request.turn_index)
    except urllib.error.HTTPError as error:
        raise HTTPException(status_code=404 if error.code == 404 else 502, detail=f'Evidence unavailable: {error.code}')
    except urllib.error.URLError as error:
        raise HTTPException(status_code=503, detail=f'Evidence source unreachable: {error.reason}')


class CorpusRequest(Contract):
    known: dict[str, str] = Field(default_factory=dict, max_length=2000)


class EmbedRequest(Contract):
    texts: list[str] = Field(min_length=1, max_length=8)

    @field_validator('texts')
    @classmethod
    def bounded(cls, texts):
        if any(not t.strip() or len(t) > 2000 for t in texts):
            raise ValueError('Each text must be 1..2000 characters')
        return texts


@app.post("/knowledge/corpus")
def knowledge_corpus(request: CorpusRequest):
    """B4: allowlisted, secret-screened documents whose index key changed, with chunk embeddings."""
    return corpus_delta(request.known)


class UploadChunksRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    kind: Literal['csv', 'json', 'geojson', 'pdf', 'png', 'jpeg']
    filename: str = Field(min_length=1, max_length=200)
    content_b64: str = Field(max_length=28_000_000)


@app.post("/uploads/chunks")
def uploads_chunks(request: UploadChunksRequest):
    """Chunks and embeddings for an uploaded text file; unverified content, kept apart from the approved corpus."""
    try:
        return upload_chunks(request.kind, request.filename, request.content_b64)
    except Exception as e:  # malformed upload (bad UTF-8, JSON, CSV or PDF structure)
        raise HTTPException(status_code=422, detail=f'Upload content could not be indexed: {type(e).__name__}')


@app.post("/knowledge/embed")
def knowledge_embed(request: EmbedRequest):
    """B4: query embeddings for the API's pgvector search (same local model as the corpus)."""
    return embed_queries(request.texts)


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


# ---- Project Studio (HG-PDS v1.0) -------------------------------------------------------------------------
from fastapi import Request, Response  # noqa: E402
from .pds.catalogue import catalogue as pds_catalogue  # noqa: E402
from .pds import parse as pds_parse  # noqa: E402


@app.get("/pds/catalogue")
def get_pds_catalogue():
    """HG-PDS v1.0 machine-readable dataset catalogue (schemas, units, rules, topology and upload limits)."""
    return pds_catalogue()


@app.post("/pds/parse")
async def pds_parse_upload(request: Request, filename: str):
    """Parse one uploaded file (CSV, XLSX, JSON, GeoJSON, GeoTIFF, documents, images or a ZIP kit) into
    normalised datasets with L1–L4 findings. Never executes content; never fills missing values."""
    data = await request.body()
    try:
        entries = pds_parse.parse_upload(filename, data)
    except pds_parse.Rejected as e:
        raise HTTPException(status_code=422, detail={'rejected': str(e)})
    except Exception as e:  # noqa: BLE001 — malformed input must be a rejection, not a crash
        raise HTTPException(status_code=422, detail={'rejected': f'{filename}: unreadable ({type(e).__name__})'})
    return {'entries': entries}


class CompileRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    project_code: str = Field(pattern=r'^[A-Z]{2,4}-\d{3}$')
    version_label: str = Field(default='draft', max_length=40)
    datasets: dict
    approvals: dict = Field(default_factory=dict)


@app.post("/pds/compile")
def pds_compile(request: CompileRequest):
    """L4–L6 validation and compilation into an engine bundle; lists assumptions that still need approval."""
    from .pds.bundle import compile_kit
    return compile_kit(request.datasets, request.project_code, request.approvals, request.version_label)


@app.put("/pds/bundles")
async def pds_register_bundle(request: Request):
    """Register a compiled bundle (kept in memory, keyed by its content hash) for X-HydroGrid-Bundle requests."""
    import json as _json
    bundle = _json.loads(await request.body())
    sha = bundle.get('__bundle_sha256__')
    if not sha:
        raise HTTPException(status_code=422, detail='bundle hash missing')
    if len(_BUNDLES) > 32:
        _BUNDLES.pop(next(iter(_BUNDLES)))
    _BUNDLES[sha] = bundle
    return {'bundle_sha256': sha}


PACKAGE_TYPES = {'blank': ('application/zip', 'HydroGrid_Project_Data_Kit_v1_blank.zip'),
                 'hg001': ('application/zip', 'HydroGrid_Project_Data_Kit_v1_HG-001.zip'),
                 'hg003': ('application/zip', 'HydroGrid_Project_Data_Kit_v1_HG-003.zip'),
                 'invalid': ('application/zip', 'HydroGrid_invalid_fixtures.zip'),
                 'xlsx': ('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'HydroGrid_tables_blank.xlsx'),
                 'xlsx-hg001': ('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'HydroGrid_tables_HG-001.xlsx'),
                 'dictionary': ('text/markdown; charset=utf-8', 'HG-PDS_v1_data_dictionary.md')}


@app.get("/pds/packages/{kind}")
def pds_package(kind: str):
    """Templates, the HG-001 export, the HG-003 design kit, invalid fixtures and the data dictionary."""
    from .pds.kits import package
    if kind not in PACKAGE_TYPES:
        raise HTTPException(status_code=404, detail='unknown package')
    media, name = PACKAGE_TYPES[kind]
    return Response(package(kind), media_type=media, headers={'Content-Disposition': f'attachment; filename="{name}"'})
